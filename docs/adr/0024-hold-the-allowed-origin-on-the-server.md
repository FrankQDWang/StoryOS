# Hold the Allowed Origin on the Server

The Server holds the allowed site as one configured public Origin, and forwarded headers do not define it, because a mis-set or compromised proxy must not change admission. Most applications trust forwarded headers behind a proxy; in StoryOS the reverse proxy terminates TLS and presents the public Host, but it is not the admission authority.
