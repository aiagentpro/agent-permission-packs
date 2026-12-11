# Drift reports

The nightly drift job writes `<pack>.json` here when a server stops listing tools that its pack still has. CI fails while a report exists, which blocks the next release. Fix the pack (remove or rename the tools, update tests), then delete the report in the same PR.
