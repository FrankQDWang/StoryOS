# Own Foundation Validation Public HTTPS Transport Without Advancing PASS-CLOUD

The paired VPS has one public `https` Host, so that the author can open the printed origin, and this public transport is not the later controlled-cloud handoff (`PASS-CLOUD`). The operator configures one Origin, the Server derives the allowed Host from it and refuses a non-loopback listen, and the TLS reverse proxy is the only public listener. Forwarded headers do not define the Origin, because a mis-set or compromised proxy must not change admission.

## Considered options

- A public HTTPS browser journey in the local check. Rejected, because a public Host and its certificate are operator identity, not package bytes.
- A proxied CDN, for example the Cloudflare orange-cloud proxy. Rejected, because it is a second Web host that terminates TLS and can change the served bytes. A DNS provider alone is permitted.
