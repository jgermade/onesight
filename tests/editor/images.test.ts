import { parse } from '@onesight/core'
import type { ElementNode } from '@onesight/core'
import { describe, expect, it } from 'vitest'
import { changesFor, choiceOf, groupImages } from '../../packages/editor/src/images.js'

const image = (url: string) => ({ url, bytes: 1 })
const node = (html: string): ElementNode => parse(html).find((child) => child.type === 'element') as ElementNode
const BIG = { src: '/b-lg.webp', width: 1600, height: 900 }
const SMALL = { src: '/b-sm.webp', width: 800, height: 450 }

describe('images', () => {
  it('are grouped by their sizes', () => {
    const groups = groupImages(['/i/a-lg.webp', '/i/a-sm.webp', '/i/a-sm.png', '/i/b-1600.jpg', '/i/b-800.jpg', '/i/photo-1.jpg', '/i/photo-2.jpg', '/i/a%20b.png'].map(image))
    expect(groups.map(({ name, url, sizes }) => [name, url, sizes.length])).toEqual([
      ['i/a.webp', '/i/a-lg.webp', 2], ['i/a-sm.png', '/i/a-sm.png', 1], ['i/b.jpg', '/i/b-1600.jpg', 2],
      ['i/photo-1.jpg', '/i/photo-1.jpg', 1], ['i/photo-2.jpg', '/i/photo-2.jpg', 1], ['i/a b.png', '/i/a%20b.png', 1],
    ])
  })

  it('have a set if their widths differ', () => {
    expect(choiceOf([BIG, SMALL])).toEqual({ ...BIG, srcset: '/b-sm.webp 800w, /b-lg.webp 1600w' })
    expect(choiceOf([BIG, { ...SMALL, width: 1600 }]).srcset).toBeUndefined()
    expect(choiceOf([SMALL])).toEqual(SMALL)
  })

  it('change the attributes that there are', () => {
    const changed = (html: string, sizes = [BIG, SMALL]) => changesFor(node(html), [0], choiceOf(sizes)).ops.map((op) => (op.op === 'setAttr' ? [op.name, op.value] : op))
    expect(changed('<img src="/a.png" alt="">')).toEqual([['src', '/b-lg.webp'], ['srcset', '/b-sm.webp 800w, /b-lg.webp 1600w']])
    expect(changed('<img src="/a.png" srcset="/a.png 9w" sizes="9px" width="9" height="9">', [SMALL]))
      .toEqual([['src', '/b-sm.webp'], ['srcset', null], ['width', '800'], ['height', '450'], ['sizes', null]])
  })

  it('do not get a fixed set when the data gives the image', () => {
    expect(changesFor(node('<img src="{src}">'), [0], choiceOf([BIG, SMALL]))).toEqual({ ops: [], bound: [{ path: ['src'], value: '/b-lg.webp' }] })
  })

  it('change the data when it has them', () => {
    expect(changesFor(node('<img src="{photo.src}" srcset="{photo.set}" width="{w}" height="1">'), [0], choiceOf([SMALL]))).toEqual({
      ops: [{ op: 'setAttr', node: [0], name: 'height', value: '450' }],
      bound: [{ path: ['photo', 'src'], value: '/b-sm.webp' }, { path: ['photo', 'set'], value: '/b-sm.webp 800w' }, { path: ['w'], value: 800 }],
    })
  })
})
