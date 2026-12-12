# Released schema upgrade fixtures

`legacy-v1.db` is the previously retained real emulator database already in this
repository. `released-v8.db` is synthetic data written by the unmodified Room v8
implementation at release source d333762bc2a9cf22877ff27f169a81126cf239b4 using
`CaptureReleasedV8Test` in the review evidence. It is not constructed by removing
columns from the latest schema. It holds a private pending note, transmitted
immutable operation, revision, capture draft, uploaded-media reference and the
server/replica cursor binding. It contains no credentials or personal data.

`ReleasedSchemaMigrationTest` opens v8 through the production migration path,
checks all retained state and verifies the new query projections. The test is
mandatory and does not skip when a fixture is missing. Room schema exports are
committed under `data/local/schemas`; retain the previous version before changing
entities. Generate the next synthetic fixture using the actually released build
before replacing its implementation, keeping schema version assertions.
