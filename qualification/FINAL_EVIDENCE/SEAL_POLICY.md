# Final seal policy

The complete recursive file set is covered by FINAL_SHA256SUMS.txt, with exactly one exclusion: FINAL_SHA256SUMS.txt itself. No runtime Data, symlinks, junctions or other reparses are allowed. Paths use forward slashes relative to the final directory; records contain lowercase SHA-256, two spaces and path.

No report or manifest claims its own hash. Independent readback and manifest SHA-256 are recorded outside the final tree in mission evidence/independent-final-readback.json. That receipt is not shipped and cannot silently change the covered file set. Any later modification requires a new seal and verification; a historical seal does not cover runtime-created Data.
