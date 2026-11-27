import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { platforms, profileId, viewportSchema, webUrl } from '../shared/contracts'

const profileSchema = z.object({
  profile_id: profileId,
  platform: z.enum(platforms),
  viewport: viewportSchema,
  url: webUrl,
  automatic_title: z.boolean().optional()
})
export type Profile = z.infer<typeof profileSchema>

export function usesAutomaticTitle(profile: Profile) {
  const generatedWosId = /^wos-(?:bootstrap-[a-f0-9]{32}|diagnostic-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/
  return profile.platform === 'wos' && generatedWosId.test(profile.profile_id)
}

export const partitionFor = (id: string): string =>
  'persist:nagi-' + createHash('sha256').update(id).digest('hex')

export class Profiles {
  private entries = new Map<string, Profile>()
  private lastWrite = Promise.resolve()

  constructor(private readonly path: string) {}

  async load() {
    try {
      const profiles = z.array(profileSchema).parse(JSON.parse(await readFile(this.path, 'utf8')))
      this.entries = new Map(profiles.map((profile) => [profile.profile_id, profile]))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  get(id: string) { return this.entries.get(id) }
  list() { return Array.from(this.entries.values()) }

  save(profile: Profile): Promise<void> {
    const writing = this.lastWrite.then(async () => {
      const next = new Map(this.entries).set(profile.profile_id, profile)
      const temporary = this.path + '.' + randomUUID()
      try {
        await writeFile(temporary, JSON.stringify([...next.values()], null, 2), { mode: 0o600 })
        await rename(temporary, this.path)
      } finally {
        await unlink(temporary).catch(() => undefined)
      }
      this.entries = next
    })
    this.lastWrite = writing.catch(() => undefined)
    return writing
  }
}
