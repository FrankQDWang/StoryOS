# Exa MCP Discovery Record, 2026-12-21

This report records one live `Discover` exchange of the MCP client adapter against the remote Exa MCP server on 2026-12-21, for [#2496](https://github.com/FrankQDWang/StoryOS/issues/2496). The research Registration revision `018f0000-0000-7001-8000-0000000e0002` pins this record. The record is an untrusted observation. It has no Registration identity, no enablement, and no execution authority.

## Method

- Command: `storyos-worker --discover-exa` on the personal instance, by the coordinator of [#2495](https://github.com/FrankQDWang/StoryOS/issues/2495). The Worker settings resolved the Credential Reference `settings:STORYOS_EXA_API_KEY`. The key was never printed.
- Transport: MCP revision `2025-11-25`, Streamable HTTP, `x-api-key` header. The exchange sent `initialize`, `notifications/initialized`, and `tools/list`. It sent no `tools/call`, so no search and no page read were metered.
- Result: one exchange, observation `discovered` at 2026-12-21T10:14:13Z.

## Discovery Record

- Server URL: `https://mcp.exa.ai/mcp`
- Server name and version (`initialize`): `exa-search-server` `3.7.0`
- Protocol revision: `2025-11-25`
- `tools/list` returned four tools. Only `agent_run` and `agent_run_status` have an output schema.

| Tool | Input schema digest | Required inputs | Annotations |
| --- | --- | --- | --- |
| `web_search_exa` | `sha256:ea70b6dbd4ca5363f0ac82944520016e45d810ecfa332c39aa1c6ece65f2e4df` | `query`, `objective`; optional `numResults` | read-only, not destructive, idempotent, open world |
| `web_fetch_exa` | `sha256:82b082d44840f7fbc9baa54818c7f22763ae572f0f43b74993e1d1b673de7840` | `urls`; optional `maxCharacters`, `offset` | read-only, not destructive, idempotent, open world |
| `agent_run` | `sha256:168e7e6aa8852cfdd899c09f0c4f8ded0458aa65a2040e6ae6f7a4c8b8456425` | none | not read-only, not destructive, not idempotent, open world |
| `agent_run_status` | `sha256:69118189484ffda4df587408a40451861b368d1a6f72f1cc942902b17b0b4bd5` | `runId` | read-only, not destructive, idempotent, closed world |

## Differences from the record of 2026-11-03

The record of 2026-11-03 is [exa-mcp-discovery-2026-11-03.md](exa-mcp-discovery-2026-11-03.md).

1. The server version changed from `3.5.0` to `3.7.0`.
2. The input schema of `web_search_exa` did not change.
3. The input schema of `web_fetch_exa` has one more optional property `offset` (integer, minimum 0), and the description of `maxCharacters` changed. The property `urls` and the list of required properties did not change.
4. The description of `web_fetch_exa` changed.
5. The server lists one more tool, `agent_run_status`. The Registration does not approve it, so it stays uncallable.

The exact comparison of ADR 0083 made the `offset` property Tool Contract Drift, and the instance quarantined revision `018f0000-0000-7001-8000-0000000e0001` at its first search on 2026-12-21. StoryOS does not send `offset`, so the rule of [ADR 0141](../adr/0141-quarantine-a-research-registration-only-when-storyos-cannot-call-its-tools.md) makes this difference a recorded change.

## Appendix: the complete Discovery Record

This is the stdout of the exchange, as `storyos-worker --discover-exa` wrote it. It holds each tool description, each input schema, each output schema, and the annotations. It holds no key.

```json
{
  "server_url": "https://mcp.exa.ai/mcp",
  "server_name": "exa-search-server",
  "server_version": "3.7.0",
  "protocol_revision": "2025-11-25",
  "tools": [
    {
      "name": "web_search_exa",
      "description": "Search the web for any topic and get clean, ready-to-use content.\n\n      Best for: Finding current information, news, facts, people, companies, or answering questions about any topic.\n      Returns: Clean text content from top search results.\n\n      Query tips:\n      describe the ideal page, not keywords. \"blog post comparing React and Vue performance\" not \"React vs Vue\".\n      Use category:people / category:company to search through Linkedin profiles / companies respectively.\n      If highlights are insufficient, follow up with web_fetch_exa on the best URLs.",
      "input_schema": {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "additionalProperties": false,
        "properties": {
          "numResults": {
            "description": "Number of search results to return (default: 10).",
            "type": "number"
          },
          "objective": {
            "description": "Goal for this search turn; say which documents should rank first, which should be excluded, and what specific facts or figures to pull from them.",
            "maxLength": 4096,
            "minLength": 1,
            "type": "string"
          },
          "query": {
            "description": "Natural language search query. Should be a semantically rich description of the ideal page, not just keywords. Optionally include category:<type> (company, people) to focus results — e.g. 'category:people John Doe software engineer'.",
            "minLength": 1,
            "type": "string"
          }
        },
        "required": [
          "query",
          "objective"
        ],
        "type": "object"
      },
      "input_schema_digest": "sha256:ea70b6dbd4ca5363f0ac82944520016e45d810ecfa332c39aa1c6ece65f2e4df",
      "output_schema": null,
      "annotations": {
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": true,
        "readOnlyHint": true
      }
    },
    {
      "name": "web_fetch_exa",
      "description": "Read a webpage's content as clean markdown. Use after web_search_exa when highlights are insufficient or to read any URL.\n\nBest for: Extracting content from known URLs. Batch multiple URLs in one call.\nReturns: Clean text and metadata for each page. A page that does not fit ends with a note giving the offset to read the next part from.",
      "input_schema": {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "additionalProperties": false,
        "properties": {
          "maxCharacters": {
            "description": "Maximum characters per page (default: 20000). A call returns at most 40,000 bytes of page text, split evenly across its URLs.",
            "minimum": 1,
            "type": "number"
          },
          "offset": {
            "description": "Character position to start reading each page from (default: 0). Each call, including a continuation, is billed as a new request.",
            "minimum": 0,
            "type": "integer"
          },
          "urls": {
            "description": "URLs to read. Batch multiple URLs in one call.",
            "items": {
              "type": "string"
            },
            "type": "array"
          }
        },
        "required": [
          "urls"
        ],
        "type": "object"
      },
      "input_schema_digest": "sha256:82b082d44840f7fbc9baa54818c7f22763ae572f0f43b74993e1d1b673de7840",
      "output_schema": null,
      "annotations": {
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": true,
        "readOnlyHint": true
      }
    },
    {
      "name": "agent_run",
      "description": "Use Exa Agent first for multi-step research, list-building, or enrichment across multiple people or companies. Pass the full task to this tool instead of running preliminary searches yourself when you need cross-source verification or a structured table of results. This starts a billable run. It returns the run ID and status, plus the output once the run completes. If the run is still running, call agent_run_status with that ID rather than starting another run. Not for a single question or lookup (use web_search_exa) or reading a known URL (use web_fetch_exa). An interrupted tool call does not cancel the run.",
      "input_schema": {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "additionalProperties": false,
        "properties": {
          "browse": {
            "description": "True lets the Agent use a cloud browser during the run. Off by default. Requires effort auto or ultra.",
            "type": "boolean"
          },
          "budget": {
            "additionalProperties": false,
            "description": "Per-run spend and duration limits for the metered auto and ultra efforts. Set it when the user names a cost or time limit.",
            "properties": {
              "maxCostDollars": {
                "description": "Maximum spend for the run in US dollars, $1–$100. Only for effort auto or ultra; defaults to $5 for auto and $20 for ultra.",
                "type": "number"
              },
              "maxDurationSeconds": {
                "description": "Soft wall-clock limit in seconds, 300–10800. Only for effort ultra; the run returns what it has found as it nears the limit.",
                "type": "integer"
              }
            },
            "type": "object"
          },
          "dataSources": {
            "description": "Exa Connect providers to enable for this run.",
            "items": {
              "additionalProperties": false,
              "properties": {
                "provider": {
                  "description": "Exa Connect provider ID. The Agent can query that provider's data during the run, alongside web search. Self-serve providers: fiber, financial_datasets, similarweb, baselayer, affiliate, particle, jinko, polymarket, macrobond. Other providers work only when enabled for your Exa team.",
                  "minLength": 1,
                  "type": "string"
                }
              },
              "required": [
                "provider"
              ],
              "type": "object"
            },
            "maxItems": 5,
            "type": "array"
          },
          "effort": {
            "description": "The effort level sets the run's cost and reasoning depth. The default is low. auto lets Exa choose the level. ultra is the highest level, for work where completeness matters more than latency or cost, such as large list building and deep multi-source research.",
            "enum": [
              "minimal",
              "low",
              "medium",
              "high",
              "xhigh",
              "ultra",
              "auto"
            ],
            "type": "string"
          },
          "input": {
            "additionalProperties": false,
            "properties": {
              "data": {
                "description": "The Agent processes or enriches these records. Each object is one entity, holding the fields you already know about it.",
                "items": {
                  "additionalProperties": {},
                  "type": "object"
                },
                "type": "array"
              },
              "exclusion": {
                "description": "Entities, rows, or records Agent should avoid returning again.",
                "items": {
                  "additionalProperties": {},
                  "type": "object"
                },
                "type": "array"
              }
            },
            "type": "object"
          },
          "outputSchema": {
            "additionalProperties": {},
            "description": "JSON Schema describing the desired research output. Prefer a top-level object with bounded arrays and source/evidence fields.",
            "type": "object"
          },
          "previousRunId": {
            "description": "ID of a completed prior run to use as context for a new run.",
            "pattern": "^agent_run_[A-Za-z0-9_-]+$",
            "type": "string"
          },
          "query": {
            "description": "Natural-language research or enrichment objective.",
            "minLength": 1,
            "type": "string"
          },
          "runId": {
            "description": "The ID of an existing run to check instead of starting a new one. It comes from the id field of an earlier agent_run result. Send it without query or any other parameter. Prefer agent_run_status for checking a run.",
            "pattern": "^agent_run_[A-Za-z0-9_-]+$",
            "type": "string"
          },
          "systemPrompt": {
            "description": "Extra instructions the Agent follows for the whole run, in addition to its built-in instructions. Use it for preferences such as sources to prefer or avoid, what counts as a duplicate, or the style of the answer. Put the task itself in query.",
            "type": "string"
          }
        },
        "type": "object"
      },
      "input_schema_digest": "sha256:168e7e6aa8852cfdd899c09f0c4f8ded0458aa65a2040e6ae6f7a4c8b8456425",
      "output_schema": {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "additionalProperties": false,
        "properties": {
          "costDollars": {
            "additionalProperties": {},
            "description": "This is the run's total and per-item cost in US dollars. Only completed runs include it.",
            "type": "object"
          },
          "error": {
            "additionalProperties": {},
            "description": "This explains why the run failed. Only failed runs include it.",
            "type": "object"
          },
          "id": {
            "description": "Agent run ID. Pass as runId to agent_run_status to check the run or retrieve its result.",
            "type": "string"
          },
          "message": {
            "description": "Next-step guidance for running runs.",
            "type": "string"
          },
          "output": {
            "anyOf": [
              {
                "additionalProperties": true,
                "properties": {
                  "files": {
                    "items": {
                      "additionalProperties": {},
                      "type": "object"
                    },
                    "type": "array"
                  },
                  "grounding": {
                    "description": "Per-field citations and confidence."
                  },
                  "structured": {
                    "description": "Output matching the caller-supplied outputSchema, if any."
                  },
                  "text": {
                    "anyOf": [
                      {
                        "minLength": 0,
                        "type": "string"
                      },
                      {
                        "type": "null"
                      }
                    ],
                    "description": "Prose answer."
                  }
                },
                "type": "object"
              },
              {
                "type": "null"
              }
            ],
            "description": "Only completed runs include this field."
          },
          "outputReady": {
            "description": "True only when status is completed.",
            "type": "boolean"
          },
          "status": {
            "description": "running means the run continues after this call returns. The other statuses are final.",
            "enum": [
              "completed",
              "running",
              "failed",
              "cancelled"
            ],
            "type": "string"
          },
          "stopReason": {
            "anyOf": [
              {
                "minLength": 0,
                "type": "string"
              },
              {
                "type": "null"
              }
            ],
            "description": "Every reason except error and cancelled means the run returned what it found."
          },
          "success": {
            "description": "True for completed and running runs; false for failed and cancelled.",
            "type": "boolean"
          },
          "usage": {
            "additionalProperties": {},
            "description": "This is the run's billed usage. Only completed runs include it.",
            "type": "object"
          }
        },
        "required": [
          "success",
          "id",
          "status",
          "outputReady"
        ],
        "type": "object"
      },
      "annotations": {
        "destructiveHint": false,
        "idempotentHint": false,
        "openWorldHint": true,
        "readOnlyHint": false
      }
    },
    {
      "name": "agent_run_status",
      "description": "Check an existing Exa Agent run and retrieve its result. If agent_run returned status running, call this with the same run ID and keep checking until it reaches completed, failed, or cancelled. Does not start or cancel a run.",
      "input_schema": {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "additionalProperties": false,
        "properties": {
          "runId": {
            "description": "The ID of the run to check. It comes from the id field of an agent_run result.",
            "pattern": "^agent_run_[A-Za-z0-9_-]+$",
            "type": "string"
          }
        },
        "required": [
          "runId"
        ],
        "type": "object"
      },
      "input_schema_digest": "sha256:69118189484ffda4df587408a40451861b368d1a6f72f1cc942902b17b0b4bd5",
      "output_schema": {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "additionalProperties": false,
        "properties": {
          "costDollars": {
            "additionalProperties": {},
            "description": "This is the run's total and per-item cost in US dollars. Only completed runs include it.",
            "type": "object"
          },
          "error": {
            "additionalProperties": {},
            "description": "This explains why the run failed. Only failed runs include it.",
            "type": "object"
          },
          "id": {
            "description": "Agent run ID. Pass as runId to agent_run_status to check the run or retrieve its result.",
            "type": "string"
          },
          "message": {
            "description": "Next-step guidance for running runs.",
            "type": "string"
          },
          "output": {
            "anyOf": [
              {
                "additionalProperties": true,
                "properties": {
                  "files": {
                    "items": {
                      "additionalProperties": {},
                      "type": "object"
                    },
                    "type": "array"
                  },
                  "grounding": {
                    "description": "Per-field citations and confidence."
                  },
                  "structured": {
                    "description": "Output matching the caller-supplied outputSchema, if any."
                  },
                  "text": {
                    "anyOf": [
                      {
                        "minLength": 0,
                        "type": "string"
                      },
                      {
                        "type": "null"
                      }
                    ],
                    "description": "Prose answer."
                  }
                },
                "type": "object"
              },
              {
                "type": "null"
              }
            ],
            "description": "Only completed runs include this field."
          },
          "outputReady": {
            "description": "True only when status is completed.",
            "type": "boolean"
          },
          "status": {
            "description": "running means the run continues after this call returns. The other statuses are final.",
            "enum": [
              "completed",
              "running",
              "failed",
              "cancelled"
            ],
            "type": "string"
          },
          "stopReason": {
            "anyOf": [
              {
                "minLength": 0,
                "type": "string"
              },
              {
                "type": "null"
              }
            ],
            "description": "Every reason except error and cancelled means the run returned what it found."
          },
          "success": {
            "description": "True for completed and running runs; false for failed and cancelled.",
            "type": "boolean"
          },
          "usage": {
            "additionalProperties": {},
            "description": "This is the run's billed usage. Only completed runs include it.",
            "type": "object"
          }
        },
        "required": [
          "success",
          "id",
          "status",
          "outputReady"
        ],
        "type": "object"
      },
      "annotations": {
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false,
        "readOnlyHint": true
      }
    }
  ]
}
```
