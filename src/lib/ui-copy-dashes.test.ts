import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const DASH = /[–—]/
const ROOT = join(import.meta.dirname, '..', '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => join(dir, file).split('\\').join('/'))
    .filter(
      (file) =>
        !file.startsWith('convex/_generated/') &&
        file !== 'src/routeTree.gen.ts',
    )
}

function textWithDashes(file: string): string[] {
  const path = join(ROOT, file)
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      if (DASH.test(node.text)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart())
        found.push(`${relative(ROOT, path)}:${line + 1}: ${node.text.trim()}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

describe('UI copy dashes guard', () => {
  it('keeps em and en dashes out of src, shared, convex strings and web manifest', () => {
    const files = [
      ...sourceFiles('src'),
      ...sourceFiles('shared'),
      ...sourceFiles('convex'),
    ]
    expect(files.length).toBeGreaterThan(100)
    expect(files.flatMap(textWithDashes)).toEqual([])
    expect(
      readFileSync(join(ROOT, 'public/manifest.json'), 'utf8'),
    ).not.toMatch(DASH)
  })
})
