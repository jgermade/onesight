import type { Operation } from '@onesight/core'
import { z } from 'zod'

const path = z.array(z.number().int().min(0))
const declarations = z.record(z.string(), z.string().nullable())

export const operationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('create'),
    html: z.string().describe('The root element of the new component, with its content.'),
  }).describe('Create the component. It must be the first operation.'),
  z.object({
    op: z.literal('insert'),
    parent: path,
    index: z.number().int().min(0).optional().describe('Position among the children. Last if omitted.'),
    html: z.string(),
  }).describe('Insert markup.'),
  z.object({
    op: z.literal('move'),
    node: path,
    parent: path,
    index: z.number().int().min(0).optional().describe('Position among the children. Last if omitted.'),
  }).describe('Move a node. parent and index refer to the document before the move.'),
  z.object({ op: z.literal('remove'), node: path }).describe('Remove a node and its content.'),
  z.object({
    op: z.literal('setAttr'),
    node: path,
    name: z.string(),
    value: z.union([z.string(), z.literal(true), z.null()])
      .describe('Text, or "{path}" to bind a value; true writes the name alone; null removes it.'),
  }).describe('Set an attribute, a prop of an instance, or an event (name "on-click", value "select(user.id)").'),
  z.object({
    op: z.literal('setText'),
    node: path,
    text: z.string().describe('Text that may contain {paths}, without markup.'),
  }).describe('Replace a text node, or all the text of an element.'),
  z.object({
    op: z.literal('setStyle'),
    selector: z.string(),
    media: z.string().optional().describe('Media query, such as "(width < 600px)".'),
    declarations: declarations.describe('CSS properties; null removes one.'),
  }).describe('Set declarations of a CSS rule of the component, creating the rule if needed.'),
  z.object({
    op: z.literal('addProp'),
    name: z.string(),
    type: z.string().describe("string, number, boolean, 'a' | 'b', a type of types.ts, or one of them followed by []."),
    optional: z.boolean().optional(),
    default: z.union([z.string(), z.number(), z.boolean()]).optional(),
    fixture: z.unknown().optional().describe('Value for the existing fixtures. Needed when the prop is required.'),
  }).describe('Declare a prop.'),
  z.object({
    op: z.literal('addVariant'),
    prop: z.string(),
    value: z.string(),
    default: z.string().optional().describe('Default value. Needed to create the prop.'),
    node: path.optional().describe('Element that carries the data-* attribute. The root if omitted.'),
    declarations: declarations.optional().describe('CSS of the variant.'),
  }).describe('Add a value to a variant prop, with its data-* attribute and its CSS rule.'),
  z.object({
    op: z.literal('setFixture'),
    name: z.string(),
    fixture: z.object({
      props: z.record(z.string(), z.unknown()),
      slots: z.record(z.string(), z.string()).optional().describe('Static HTML by slot; "default" is the unnamed one.'),
    }).nullable(),
  }).describe('Create or replace a case of example data; null removes it. "default" is required.'),
  z.object({
    op: z.literal('setType'),
    name: z.string(),
    members: z.record(z.string(), z.string()).describe('Type of each member. A name ending in "?" is optional.'),
  }).describe('Create or replace a data type shared by all components.'),
])

// Fails to compile if the schema and the operations of core drift apart.
const _check: (value: z.infer<typeof operationSchema>) => Operation = (value) => value
void _check
