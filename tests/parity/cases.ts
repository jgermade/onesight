import type { ComponentSource, ProjectSource } from '@onesight/core'
import { printType, validateProject } from '../../packages/core/test/rust.js'

export interface Case {
  readonly title: string
  readonly component: string
  /** Generated component that uses the tested one with the props and slots of a fixture. */
  readonly wrapper: string
  readonly props: Readonly<Record<string, unknown>>
  readonly slots: Readonly<Record<string, string>>
}

/**
 * Adds one wrapper per fixture. Written in the format itself, a wrapper gives every
 * target the same slots and event listeners without framework-specific test code.
 */
export function withCases(project: ProjectSource): { project: ProjectSource; cases: Case[] } {
  const { diagnostics, signatures } = validateProject(project)
  if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics, null, 2))
  const components: Record<string, ComponentSource> = { ...project.components }
  const cases: Case[] = []

  for (const [component, signature] of signatures) {
    const fixtures = JSON.parse(project.components[component]!.fixtures) as Record<
      string, { props: Record<string, unknown>; slots?: Record<string, string> }
    >
    // Nothing contains a view: it is shown as it is. With one example, because its name is the one of the case.
    if (signature.isView) {
      cases.push({ title: `${component}: default`, component, wrapper: component, props: fixtures.default!.props, slots: {} })
      continue
    }
    Object.entries(fixtures).forEach(([name, { props, slots = {} }], index) => {
      const wrapper = `case-${component}-${index}`
      const declared = Object.keys(props).map((key) => `${key}: ${printType(signature.props.get(key)!.type)}`)
      const attributes = [
        ...Object.keys(props).map((key) => `${key}="{${key}}"`),
        ...[...signature.events].map(([event, argument]) => `on-${event}="${event}(${argument ? '$value' : ''})"`),
      ]
      const fills = Object.entries(slots).map(([slot, html]) =>
        slot === 'default' ? html : `<template slot="${slot}">${html}</template>`,
      )
      components[wrapper] = {
        html: `<template component="${wrapper}" props="${declared.join('; ')}"><div><${component} ${attributes.join(' ')}>${fills.join('')}</${component}></div></template>`,
        css: '',
        fixtures: JSON.stringify({ default: { props } }),
      }
      cases.push({ title: `${component}: ${name}`, component, wrapper, props, slots })
    })
  }
  return { project: { ...project, components }, cases }
}
