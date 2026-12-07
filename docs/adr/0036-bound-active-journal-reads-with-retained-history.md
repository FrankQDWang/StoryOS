# Bound Active Journal Reads With Retained History

The lifetime history of the Local Edit Journal entered each input read, so a long session reached the 2400-item guard and input stopped. IndexedDB version 4 adds a working-set index (`working_partition`), and before an input the collected prefix of settled groups leaves that index in one strict transaction that retains each row under its original primary key, so the historical identities and the settlement proof stay inspectable while the input read stays bounded. Clearing the history would remove required proof, a higher limit would only postpone the defect, and a read of all history keeps the active path unbounded.

## Consequences

- A settled group that the collection does not take leaves with the next collected group only when the Journal proves that no later work needs it. A conflicted or refused group, a `no_effect` group that the Journal does not prove, and each group after it stay in the working set, because they can hold author text that did not save.
