/**
 * What an area can be drawn with: one of a fixed set of icons and colours,
 * chosen from its menu. The names are what is stored on the list, so the
 * server can check them without knowing how they are drawn (parts.tsx).
 */
export const AREA_ICONS = [
  'folder', 'book', 'graduation', 'briefcase', 'laptop', 'code',
  'rocket', 'package', 'pen', 'camera', 'film', 'megaphone',
  'heart', 'moon', 'sun', 'house', 'dumbbell', 'leaf',
  'plane', 'users', 'wallet', 'music', 'palette', 'target',
] as const
export type AreaIconName = (typeof AREA_ICONS)[number]

export const AREA_COLORS = ['blue', 'teal', 'green', 'amber', 'orange', 'rose', 'violet', 'slate'] as const
export type AreaColor = (typeof AREA_COLORS)[number]

export const isAreaIcon = (v: unknown): v is AreaIconName => typeof v === 'string' && (AREA_ICONS as readonly string[]).includes(v)
export const isAreaColor = (v: unknown): v is AreaColor => typeof v === 'string' && (AREA_COLORS as readonly string[]).includes(v)

/** An area nobody has styled yet still gets a colour of its own, the same one every time. */
export function areaStyle(l: { id: number; icon?: string | null; color?: string | null }): { icon: AreaIconName; color: AreaColor } {
  return {
    icon: isAreaIcon(l.icon) ? l.icon : 'folder',
    color: isAreaColor(l.color) ? l.color : AREA_COLORS[l.id % AREA_COLORS.length],
  }
}
