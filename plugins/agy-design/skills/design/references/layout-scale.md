# Shared dimensions

Inspect the same interaction at the same size across drafts. Identify which spacing relationship, text style or corner should stay together when it changes. Prefer an existing project role. Keep deliberate differences in density, platform and content hierarchy.

- For unbound sizes call design_index_system with previewOnly true and measureScale set to the relevant source IDs. Exclude theme copies. Repetition is a clue. Confirm intent from the reference and existing system. Register new roles only when project-wide changes are in scope.
- Call design_upsert_board with id and scaleBindings such as `[{"family":"type","role":"body"}]`. Families are type, space and radius. Check the property names and counts. This binds every eligible occurrence of the same size and unit within that family in one CSS layer. If only a subset belongs together, edit the specific selector instead.
- To apply, repeat the same request with expectedRoleHash from previewHash. Refresh untouched theme copies. Replay the same states and inspect the narrow view. Changing a token in a throwaway copy should affect only the intended elements.

Do not add roles to raise a coverage score. An unchanged screenshot cannot establish a working binding.
