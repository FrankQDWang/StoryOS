# Give the Agent the Whole Manuscript through Host Tools, and Add a Hybrid Search with pgvector and a Volcengine Embedding Model

The context of a Run held only the current Chapter and the selection references, and the author wants the Agent to find text in the whole manuscript, with a cheap keyword search as the usual tool and a hybrid search with a vector side for a question that the keyword search cannot answer. A Run of the author gets a bounded Chapter list and the Host Tools `read_chapter` and `search_manuscript`, and `hybrid_search_manuscript` only when the deployment has an embedding configuration and the database has the vector table; the hybrid search joins an exact-term list and a vector list with Reciprocal Rank Fusion. The vectors are a Retrieval Index in PostgreSQL with `pgvector`, which background work makes with the Volcengine Ark model `doubao-embedding-vision-251215` through the model destination of the deployment, because PostgreSQL stays the one store with one Project Isolation and the probe of 2026-11-16 showed that this model works on the route of the plan.

## Considered options

- One search that always uses the vector side. Rejected by the author: the keyword search is cheaper and answers most questions.
- The whole manuscript in each context. Rejected: the cost of each request would grow with the length of the novel.
- A local embedding model, for example `Qwen3-Embedding-0.6B` or `bge-m3`. Kept as the fallback: it adds a model file of 0.6 to 1.2 GB to the server, processor load, and a native dependency of the build.
- A keyword index (PGroonga or a BM25 extension). Rejected for now: one novel has about 10,000 to 20,000 Blocks, an exact scan is fast at that size, and the BM25 extensions of the study have the AGPL-3.0 license.
- A separate vector database. Rejected: PostgreSQL stays the one store, with one Project Isolation.

## Consequences

- The embedding route is for the personal use of the author, as the text model is (ADR 0048). A commercial use needs another route and a new ADR.
- The embedding requests are a new cost of the deployment, and they send Chapter text to the same Provider that gets the writing requests.
- A later ticket can set a smaller bound for the result of `search_manuscript` only with a record of its measurement.
