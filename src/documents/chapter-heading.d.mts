import type { ChapterInput } from './model'

export function openingHeading(chapter: ChapterInput): { index: number; text: string; matchesTitle: boolean } | undefined
export function hasChapterHeading(chapter: ChapterInput): boolean
