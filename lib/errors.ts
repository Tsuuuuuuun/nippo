/** catch した値はエラーとは限らないので、ここで文字にする */
export const messageOf = (e: unknown): string => e instanceof Error ? e.message : String(e)
