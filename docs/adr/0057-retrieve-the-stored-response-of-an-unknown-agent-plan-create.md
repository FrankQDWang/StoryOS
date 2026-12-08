# Retrieve the Stored Response of an Unknown Agent Plan Create

A Create with an unknown outcome after a dropped stream or a Worker crash can have a finished response that the destination stored. The Agent Plan adapter maps a Retrieve to one `GET {endpoint}/responses/{reference}` with no retry, a streamed Create commits its response reference at the first report so that a restart keeps it, and the Host admits a Retrieve only when the profile of the pinned Registration qualifies retrieval or the qualification is authorized and the pinned Registration requires retrieval, because documentation is not qualification. The route has no usable cancel operation, so the adapter refuses each Abort before its dispatch claim, and the cancelled Attempt keeps its unknown outcome until a retrieved result reconciles its usage as evidence only.

## Consequences

- The route serves only a response that finished and that it stored. A streamed response whose connection closed before the terminal event gave `http_404:ResourceNotFound` also after 8.5 minutes, so the only further recovery of such an Attempt is the one bounded successor.
