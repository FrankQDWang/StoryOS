# Deliver and Verify the Paired Production Web Host

The Server binary and its fixed Web resources ship as one release package, and the Server serves the pages and resources from the origin of its API after it checks them against the generated resource manifest. A separate Web server or CDN was rejected, because same-origin delivery meets the boundary with no second runtime or release authority, and embedding the page in another page was rejected, because HTTP `frame-ancestors 'none'` is a required protection that a meta policy cannot give.
