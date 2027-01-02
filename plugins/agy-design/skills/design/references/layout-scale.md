# Shared dimensions

Inspect the same interaction at the same size across drafts. Identify which spacing relationship, text style or corner should stay together when it changes. Prefer an existing project role. Keep deliberate differences in density, platform and content hierarchy.

- For unbound sizes call design_index_system with previewOnly true and measureScale set to the relevant source IDs. Exclude theme copies. Repetition is a clue. Confirm intent from the reference and existing system. Register new roles only when project-wide changes are in scope.
- Call design_upsert_board with id and scaleBindings such as `[{"family":"type","role":"body"}]`. Families are type, space and radius. Check the property names and counts. This binds every eligible occurrence of the same size and unit within that family in one CSS layer. If only a subset belongs together, edit the specific selector instead.
- To apply, repeat the same request with expectedRoleHash from previewHash. Refresh untouched theme copies. Replay the same states and inspect the narrow view. Changing a token in a throwaway copy should affect only the intended elements.

Do not add roles to raise a coverage score. An unchanged screenshot cannot establish a working binding.

## Project roles

When project tokens are starter values, inspect the studio view with runId and referenceBoardId. Compare renderedReference with the actual standard. Use system.inherited and rolePage up to system.rolePages for relevant named roles. Measurements alone do not define a token.

- Prefer established bindings. For matching CSS aliases on a same-platform draft, preview design_upsert_board with id and inheritRolesFrom. Check proposed bindings. To apply within scope pass the same IDs and expectedRoleHash from previewHash. Recheck both appearances.
- Only when project-wide edits are authorized, preview confirmed values with design_index_system, previewOnly true and roleTokens (lowercase names and simple values). Check conflicts and affected drafts. Apply the same list with previewOnly false and expectedHash from previewHash. Use the returned variables on the intended roles. Keep platform and appearance differences. Recheck affected screens.
- For actual shared UI use design_upsert_component and `<ag-part src="name" data-ue-id="instance"></ag-part>`. Inspect individual sources only if component interfaces leave uncertainty. Review shared changes before applying.
