# Request log

Times are UTC. The time of a model request is the time of its attempt identity. Each request ID is the response reference of the provider.

| # | Time | Case, RunStep | Request ID | Result | Input / output tokens |
| --- | --- | --- | --- | --- | --- |
| 1 | 17:31:44 | `key_in_inside_pocket`, 0 | `resp_03AaLSTrryrBXIAQAAAAB-u6x_AQGQv_8Su6_nogCLaswIKCXppwo` | settled | 8506 / 260 |
| 2 | 17:31:50 | `key_in_inside_pocket`, 1 | `resp_03AaLSTtIPrBWW1AAAAAB-u6x_AQJcpM1Ct0T5pACLaswIKCXppwo` | settled | 9499 / 3755 |
| 3 | 17:33:05 | `key_in_inside_pocket`, 2 | `resp_03AaLST_iNrBU9yAAAAAB-u6x_AQJAG5wMjCrqCgCLaswIKCXppwo` | settled | 11255 / 186 |
| 4 | 17:33:13 | `old_promise_with_no_cue`, 0 | `resp_03AaLSUBZ7rBga4wAAAAB-u6x_AQGXkfiAG9ByCwCLaswIKCXppwo` | settled | 8454 / 286 |
| 5 | 17:33:18 | `old_promise_with_no_cue`, 1 | `resp_03AaLSUCqjrBUK-QAAAAB-u6x_AQHJYasPYu7F1gCLaswIKCXppwo` | settled | 10104 / 5713 |
| 6 | 17:35:04 | `old_promise_with_no_cue`, 2 | `resp_03AaLSUcjgrBVfHAAAAAB-u6x_AQH-JHSBs2bcEQCLaswIKCXppwo` | settled | 12594 / 164 |

Total: 6 model requests, 60412 reported input tokens, 10364 output tokens.

| Embedding request | Time | Kind | Result | Input tokens |
| --- | --- | --- | --- | --- |
| 1 | 17:33:11 | passage_index | vector | 121 |
| 2 | 17:33:12 | passage_index | vector | 69 |
| 3 | 17:33:12 | passage_index | vector | 64 |
| 4 | 17:33:12 | passage_index | vector | 69 |
| 5 | 17:33:13 | passage_index | vector | 127 |

The product gives no provider request ID for an embedding request.
