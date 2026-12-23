import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Todo, TodoList } from './todos'
import { addTags, chipTags, effectiveTags } from './tags'

const list = (id: number, kind: 'project' | 'area', tags: string[]) => ({ id, kind, tags }) as TodoList
const todo = (listId: number | null, tags: string[] = []) => ({ listId, tags }) as Todo
const lists = [list(1, 'project', ['work', 'q4']), list(2, 'area', ['kept'])]

test('a to-do carries its own tags and its project’s, once each; an area gives none', () => {
  assert.deepEqual(effectiveTags(todo(1, ['work', 'call']), lists), ['work', 'call', 'q4'])
  assert.deepEqual(effectiveTags(todo(2, ['call']), lists), ['call'])
  assert.deepEqual(effectiveTags(todo(null), lists), [])
  assert.deepEqual(effectiveTags(todo(9), lists), [])
})

test('chips: a project tag shows only where it tells items apart', () => {
  assert.deepEqual(chipTags([todo(1), todo(null, ['home'])], lists), ['home', 'q4', 'work'], 'mixed page')
  assert.deepEqual(chipTags([todo(1, ['call']), todo(1)], lists), ['call'], 'the project’s own page')
  assert.deepEqual(chipTags([todo(1, ['work']), todo(1)], lists), [], 'even if one to-do repeats it')
  assert.deepEqual(chipTags([todo(1, ['work'])], lists), [], 'the only to-do repeats it')
  assert.deepEqual(chipTags([todo(1, ['work']), todo(1, ['work'])], lists), [], 'all of them do')
  assert.deepEqual(chipTags([todo(null, ['home']), todo(null, ['home'])], lists), ['home'], 'own tags, as before')
  assert.deepEqual(chipTags([], lists), [])
})

test('the chosen tag keeps its chip', () => {
  assert.deepEqual(chipTags([todo(1)], lists, 'work'), ['work'])
  assert.deepEqual(chipTags([], lists, 'gone'), ['gone'])
})

test('typed tags: split, de-hashed, never twice', () => {
  assert.deepEqual(addTags(['a'], ' #b, c  a ,'), ['a', 'b', 'c'])
  assert.deepEqual(addTags(['a'], '  '), ['a'])
})
