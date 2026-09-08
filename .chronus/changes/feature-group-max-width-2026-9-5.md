---
changeKind: feature
packages:
  - "@alloy-js/core"
---

Add an optional `max` prop to `<group>`. When set, the group's children are measured in their flat form against `max`, wherever the group appears, and a group wider than that breaks even if it would have fit the line. It is a cap below `printWidth`, not a replacement: a group within `max` still breaks when it does not fit the space left on the line. This suits layout rules stated per construct rather than per line — a style that caps argument lists, collection literals or call chains below the file's print width.
