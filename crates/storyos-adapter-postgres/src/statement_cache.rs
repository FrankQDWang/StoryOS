//! The runtime connection with a cache of its prepared statements (ADR 0114).
//!
//! The types keep the names of the driver types that they replace, so that each call site stays as
//! it is. A second run of one statement text on one connection sends no prepare step: one round
//! trip in place of two. The cache ends with its connection.

#[cfg(test)]
#[path = "statement_cache_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "statement_cache_waits.rs"]
pub(crate) mod waits;

use std::collections::HashMap;
use std::future::Future;
use std::sync::Mutex;
use std::task::Poll;

use tokio_postgres::types::ToSql;
use tokio_postgres::{Error, IsolationLevel, Row, Statement};

/// The limit of the kept statements of one connection. The connection closes the statement of the
/// oldest use first, and its next use needs one more round trip. In a log of ordinary writing the
/// Server used 239 statements: a limit of 128 cost 1,934 of these trips in 71,420 uses, and 192
/// cost 176. One kept statement holds about 67 KB in the session of the database with its generic
/// plan (PostgreSQL 17), so a full cache holds 12.5 MB. The memory of a database with 0.5 GB sets
/// this limit, not the count of the statements.
pub(crate) const STATEMENT_CAPACITY: usize = 192;

/// The prepared statements of one connection, by text. The code gives no parameter types, so the
/// database infers them from the text: one text has one set of parameter types.
#[derive(Default)]
struct StatementCache {
    kept: Mutex<KeptStatements>,
}

#[derive(Default)]
struct KeptStatements {
    by_text: HashMap<String, KeptStatement>,
    clock: u64,
}

struct KeptStatement {
    statement: Statement,
    last_use: u64,
}

impl StatementCache {
    fn get(&self, text: &str) -> Option<Statement> {
        let mut kept = self.kept.lock().ok()?;
        kept.clock += 1;
        let clock = kept.clock;
        let entry = kept.by_text.get_mut(text)?;
        entry.last_use = clock;
        Some(entry.statement.clone())
    }

    // A dropped `Statement` tells the database to close it, so an evicted statement also leaves
    // the session.
    fn keep(&self, text: &str, statement: &Statement) {
        let Ok(mut kept) = self.kept.lock() else {
            return;
        };
        kept.clock += 1;
        let clock = kept.clock;
        if !kept.by_text.contains_key(text) && kept.by_text.len() >= STATEMENT_CAPACITY {
            let oldest = kept
                .by_text
                .iter()
                .min_by_key(|(_, entry)| entry.last_use)
                .map(|(oldest, _)| oldest.clone());
            if let Some(oldest) = oldest {
                kept.by_text.remove(&oldest);
            }
        }
        kept.by_text.insert(
            text.to_owned(),
            KeptStatement {
                statement: statement.clone(),
                last_use: clock,
            },
        );
    }

    async fn prepared(
        &self,
        connection: &impl tokio_postgres::GenericClient,
        text: &str,
    ) -> Result<Statement, Error> {
        if let Some(statement) = self.get(text) {
            return Ok(statement);
        }
        #[cfg(test)]
        let _answer = waits::sent();
        let statement = connection.prepare(text).await?;
        self.keep(text, &statement);
        Ok(statement)
    }
}

/// One runtime connection and its prepared statements.
///
/// Statements that a caller sends together, for example in one `tokio::join!`, run in the order
/// of their calls: a call sends its request before a later call sends its own, also when its
/// statement needs a prepare step first.
pub(crate) struct Client {
    connection: tokio_postgres::Client,
    statements: StatementCache,
    send_order: tokio::sync::Mutex<()>,
}

impl Client {
    pub(crate) fn new(connection: tokio_postgres::Client) -> Self {
        Self {
            connection,
            statements: StatementCache::default(),
            send_order: tokio::sync::Mutex::new(()),
        }
    }

    /// Prepares `text` and sends the request of `answer`. The lock is fair, so the calls send in
    /// the order of their first poll.
    async fn in_order<T, F>(
        &self,
        text: &str,
        answer: impl FnOnce(Statement) -> F,
    ) -> Result<T, Error>
    where
        F: Future<Output = Result<T, Error>>,
    {
        // A free lock comes with no wait and with no cooperative yield of the task, so the calls
        // of one `tokio::join!` queue their requests in one poll.
        let turn = match self.send_order.try_lock() {
            Ok(turn) => turn,
            Err(_) => self.send_order.lock().await,
        };
        let statement = self.statements.prepared(&self.connection, text).await?;
        #[cfg(test)]
        let _answer = waits::sent();
        let mut answer = std::pin::pin!(answer(statement));
        // The first poll of a driver request sends it.
        let sent = std::future::poll_fn(|context| Poll::Ready(answer.as_mut().poll(context))).await;
        drop(turn);
        match sent {
            Poll::Ready(result) => result,
            Poll::Pending => answer.await,
        }
    }

    pub(crate) async fn query(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Vec<Row>, Error> {
        self.in_order(text, |statement| async move {
            self.connection.query(&statement, params).await
        })
        .await
    }

    pub(crate) async fn query_one(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Row, Error> {
        self.in_order(text, |statement| async move {
            self.connection.query_one(&statement, params).await
        })
        .await
    }

    pub(crate) async fn query_opt(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Option<Row>, Error> {
        self.in_order(text, |statement| async move {
            self.connection.query_opt(&statement, params).await
        })
        .await
    }

    pub(crate) async fn execute(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<u64, Error> {
        self.in_order(text, |statement| async move {
            self.connection.execute(&statement, params).await
        })
        .await
    }

    /// Sends the text with the simple protocol, so it keeps no statement.
    pub(crate) async fn batch_execute(&self, text: &str) -> Result<(), Error> {
        #[cfg(test)]
        let _answer = waits::sent();
        self.connection.batch_execute(text).await
    }

    pub(crate) async fn transaction(&mut self) -> Result<Transaction<'_>, Error> {
        Ok(Transaction {
            transaction: self.connection.transaction().await?,
            statements: &self.statements,
        })
    }

    pub(crate) fn build_transaction(&mut self) -> TransactionBuilder<'_> {
        TransactionBuilder {
            builder: self.connection.build_transaction(),
            statements: &self.statements,
        }
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.connection.is_closed()
    }
}

/// Runs `futures` together and gives their outputs in the order of the list. Each poll polls the
/// futures in that order, so their statements on one [`Client`] go in that order (#2117).
pub(crate) async fn together<F: Future>(futures: impl IntoIterator<Item = F>) -> Vec<F::Output> {
    let mut running: Vec<_> = futures.into_iter().map(Box::pin).collect();
    let mut outputs: Vec<Option<F::Output>> = running.iter().map(|_| None).collect();
    std::future::poll_fn(|context| {
        let mut ready = true;
        for (future, output) in running.iter_mut().zip(&mut outputs) {
            if output.is_none() {
                match future.as_mut().poll(context) {
                    Poll::Ready(value) => *output = Some(value),
                    Poll::Pending => ready = false,
                }
            }
        }
        if ready {
            Poll::Ready(())
        } else {
            Poll::Pending
        }
    })
    .await;
    outputs.into_iter().flatten().collect()
}

/// A transaction on a [`Client`]; it rolls back on drop, as the driver transaction does.
pub(crate) struct Transaction<'a> {
    transaction: tokio_postgres::Transaction<'a>,
    statements: &'a StatementCache,
}

impl Transaction<'_> {
    pub(crate) async fn query(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Vec<Row>, Error> {
        let statement = self.statements.prepared(&self.transaction, text).await?;
        self.transaction.query(&statement, params).await
    }

    pub(crate) async fn query_one(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Row, Error> {
        let statement = self.statements.prepared(&self.transaction, text).await?;
        self.transaction.query_one(&statement, params).await
    }

    pub(crate) async fn query_opt(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Option<Row>, Error> {
        let statement = self.statements.prepared(&self.transaction, text).await?;
        self.transaction.query_opt(&statement, params).await
    }

    pub(crate) async fn execute(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<u64, Error> {
        let statement = self.statements.prepared(&self.transaction, text).await?;
        self.transaction.execute(&statement, params).await
    }

    pub(crate) async fn commit(self) -> Result<(), Error> {
        self.transaction.commit().await
    }

    pub(crate) async fn rollback(self) -> Result<(), Error> {
        self.transaction.rollback().await
    }
}

/// The isolation level and the access mode of a [`Transaction`] before it starts.
pub(crate) struct TransactionBuilder<'a> {
    builder: tokio_postgres::TransactionBuilder<'a>,
    statements: &'a StatementCache,
}

impl<'a> TransactionBuilder<'a> {
    pub(crate) fn isolation_level(self, level: IsolationLevel) -> Self {
        Self {
            builder: self.builder.isolation_level(level),
            statements: self.statements,
        }
    }

    pub(crate) fn read_only(self, read_only: bool) -> Self {
        Self {
            builder: self.builder.read_only(read_only),
            statements: self.statements,
        }
    }

    pub(crate) async fn start(self) -> Result<Transaction<'a>, Error> {
        Ok(Transaction {
            transaction: self.builder.start().await?,
            statements: self.statements,
        })
    }
}

/// The statements of a [`Client`] or of a [`Transaction`], for a helper that runs inside the
/// transaction of its caller or as one autocommit read. It runs no transaction control.
pub(crate) trait GenericClient: Sync {
    fn query(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> impl Future<Output = Result<Vec<Row>, Error>> + Send;

    fn query_one(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> impl Future<Output = Result<Row, Error>> + Send;

    fn query_opt(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> impl Future<Output = Result<Option<Row>, Error>> + Send;

    fn execute(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> impl Future<Output = Result<u64, Error>> + Send;
}

impl GenericClient for Client {
    async fn query(&self, text: &str, params: &[&(dyn ToSql + Sync)]) -> Result<Vec<Row>, Error> {
        Client::query(self, text, params).await
    }

    async fn query_one(&self, text: &str, params: &[&(dyn ToSql + Sync)]) -> Result<Row, Error> {
        Client::query_one(self, text, params).await
    }

    async fn query_opt(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Option<Row>, Error> {
        Client::query_opt(self, text, params).await
    }

    async fn execute(&self, text: &str, params: &[&(dyn ToSql + Sync)]) -> Result<u64, Error> {
        Client::execute(self, text, params).await
    }
}

impl GenericClient for Transaction<'_> {
    async fn query(&self, text: &str, params: &[&(dyn ToSql + Sync)]) -> Result<Vec<Row>, Error> {
        Transaction::query(self, text, params).await
    }

    async fn query_one(&self, text: &str, params: &[&(dyn ToSql + Sync)]) -> Result<Row, Error> {
        Transaction::query_one(self, text, params).await
    }

    async fn query_opt(
        &self,
        text: &str,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Option<Row>, Error> {
        Transaction::query_opt(self, text, params).await
    }

    async fn execute(&self, text: &str, params: &[&(dyn ToSql + Sync)]) -> Result<u64, Error> {
        Transaction::execute(self, text, params).await
    }
}
