# Give the Agent the Whole Manuscript through Host Tools, and Add a Hybrid Search with pgvector and a Volcengine Embedding Model

The context of a Run held only the Current Chapter and the selection references, and the author wants the Agent to find text in the whole manuscript. A Run of the author gets a Chapter list and the Host Tools `read_chapter` and `search_manuscript`, and a hybrid search with vectors for a question that a keyword search cannot answer. The vectors are in PostgreSQL with `pgvector`, so there is one store with one Project Isolation. The Volcengine model `doubao-embedding-vision-251215` makes them, because a probe on 2026-11-16 showed that it works with the Volcengine Agent Plan of the author.

## Considered options

- Always the vector side. Rejected by the author: the keyword search is cheaper and answers most questions.
- The whole manuscript in each context. Rejected: the cost of each request grows with the novel.
- A local embedding model. Kept as the fallback: it adds a model file of 0.6 to 1.2 GB and processor load.
- A keyword index. Rejected for now: an exact scan of one novel is fast, and the examined BM25 extensions have the AGPL-3.0 license.

## Consequences

- The embedding route is for the personal use of the author (ADR 0048). A commercial use needs a new ADR.
- A smaller bound for the result of `search_manuscript` needs a record of its measurement.
