import { newer } from './version'
import type { Game } from './catalog'

// Only releases verified to implement the profile contract receive account data.
const compatible: Record<string, { repo: string; first: string; mac: string; win: string }> = {
  river: { repo: 'vldvr/river', first: '1.8.5', mac: 'River.app', win: 'River.exe' },
  chess: { repo: 'sevensave/chess', first: '0.1.0', mac: 'Chess.app', win: 'Chess.exe' },
}

export function acceptsProfile(game: Pick<Game, 'id' | 'repo' | 'executable'>, version: string): boolean {
  const match = Object.hasOwn(compatible, game.id) ? compatible[game.id] : undefined
  return !!match && match.repo === game.repo && match.mac === game.executable.mac && match.win === game.executable.win &&
    /^v?\d+\.\d+\.\d+$/.test(version) && !newer(match.first, version)
}
