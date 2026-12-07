# Stage a Pinned Export Source at Admission

Export admission copies the facts that the later Worker settlement reads into one Pinned Export Source, bound to the source Snapshot of the operation, and the Worker renders or packs only from that source. Reading the live Project rows at settlement was rejected, because rows, Heads, and Archive families can change after admission, so a delayed export could name Snapshot `N` with the bytes of `N+1`, and a higher transaction isolation cannot bring back the admitted state.
