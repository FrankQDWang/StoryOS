//! Test support of the connection module: a listener connection over another stream, for the
//! fake server of the listener tests.

use std::sync::{Arc, Mutex};

use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;
use tokio_postgres::{Config, NoTls};

use super::{Arrival, ListenerDriver, Notifications, drive};
use crate::statement_cache::Client;

/// Opens a listener connection over `stream`, with the driver of `listener`.
pub(crate) async fn listener_over<S>(
    stream: S,
    arrivals: mpsc::UnboundedSender<Arrival>,
) -> Result<(Client, ListenerDriver), tokio_postgres::Error>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let config = Config::new().user("storyos").clone();
    let (client, connection) = config.connect_raw(stream, NoTls).await?;
    let arrivals = Arc::new(Mutex::new(Some(arrivals)));
    let notifications = Notifications::Forwarded(Arc::clone(&arrivals));
    let driver = ListenerDriver(tokio::spawn(drive(connection, notifications)), arrivals);
    Ok((Client::new(client), driver))
}
