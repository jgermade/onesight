/** Constants, errors and functions over data that is already in JavaScript, which Rust does not have to answer. */
export { VOID_ELEMENTS, getAttribute, isBlank } from '../../../packages/core/src/ast.js'
export { ContentError } from '../../../packages/core/src/content.js'
export { scopeAttribute } from '../../../packages/core/src/css.js'
export { FormatError } from '../../../packages/core/src/diagnostics.js'
export { isCamelCase, printCondition, printPath } from '../../../packages/core/src/expression.js'
export {
  mayBeEmpty, namedTypes, pascalCase, printAccess, printResolved, printRichText, richTextOf, scopeValue, walkModel,
} from '../../../packages/core/src/model.js'
export { OperationError } from '../../../packages/core/src/operations.js'
export { BLOCK_HOLDERS, RICH_TAGS } from '../../../packages/core/src/rich-text.js'
export { DEFAULT_SLOT, meaningOf, staticValue } from '../../../packages/core/src/semantics.js'
export { TreeError, elementAt, indexedChildren, nodeAt, printNodePath } from '../../../packages/core/src/tree.js'
export { BOOLEAN, NUMBER, RICH_TYPES, STRING, isRecord, matchesType, resolvePath, unknownType } from '../../../packages/core/src/types.js'
export { BOOLEAN_ATTRIBUTES, COMPONENT_NAME } from '../../../packages/core/src/validate.js'
