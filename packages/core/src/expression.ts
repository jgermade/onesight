export type Path = readonly [string, ...string[]]

export interface Condition {
  readonly negated: boolean
  readonly path: Path
}
