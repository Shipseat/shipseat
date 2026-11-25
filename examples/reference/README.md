# Reference walk

One path through the family, with in-memory providers and no accounts:

work item created, claimed (a second claimant loses), branch and commit, change opened, review bound to the exact commit, merge, item delivered, notification sent.

```
cd examples/reference
npx shipseat --pretty run reference walk
npx shipseat --pretty status
npx shipseat --pretty doctor
```

Every step logs through the shared log contract into `logs/`. Swap a provider by registering a different implementation of the same port; the walk itself does not change.
