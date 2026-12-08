import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { SlotError } from '../slots/write-gate'

export type MasterScope = { kind: 'master' }
export type SlotScope = {
  kind: 'slot'
  slotId: string
  leaseId: string
  holder: string
  generation: number
  capabilityPackIds?: readonly string[]
}
export type McpAuthScope = MasterScope | SlotScope

export type SlotLeaseSummary = {
  lease_id: string
  slot_id: string
  holder: string
  generation: number
  issued_at: string
  expires_at: string | null
  capability_pack_ids?: readonly string[]
}

type StoredLease = SlotLeaseSummary & {
  tokenHash: Buffer
  expiresAtMs: number | null
}

function hashToken(token: string) {
  return createHash('sha256').update(token, 'utf8').digest()
}

export class SlotLeaseRegistry {
  private readonly active = new Map<string, StoredLease>()
  private readonly generations = new Map<string, number>()

  private prune(slotId?: string) {
    const now = Date.now()
    if (slotId !== undefined) {
      const entry = this.active.get(slotId)
      if (entry && entry.expiresAtMs !== null && entry.expiresAtMs <= now) {
        this.active.delete(slotId)
      }
      return
    }
    for (const [id, entry] of this.active) {
      if (entry.expiresAtMs !== null && entry.expiresAtMs <= now) {
        this.active.delete(id)
      }
    }
  }

  private summary(entry: StoredLease): SlotLeaseSummary {
    return {
      lease_id: entry.lease_id,
      slot_id: entry.slot_id,
      holder: entry.holder,
      generation: entry.generation,
      issued_at: entry.issued_at,
      expires_at: entry.expires_at,
      ...(entry.capability_pack_ids && { capability_pack_ids: [...entry.capability_pack_ids] })
    }
  }

  private mint(slotId: string, holder: string, ttlSeconds?: number, capabilityPackIds?: readonly string[]) {
    const token = randomBytes(32).toString('hex')
    const generation = (this.generations.get(slotId) ?? 0) + 1
    this.generations.set(slotId, generation)
    const now = Date.now()
    const expiresAtMs = ttlSeconds ? now + ttlSeconds * 1000 : null
    const entry: StoredLease = {
      lease_id: randomUUID(),
      slot_id: slotId,
      holder,
      generation,
      issued_at: new Date(now).toISOString(),
      expires_at: expiresAtMs === null ? null : new Date(expiresAtMs).toISOString(),
      tokenHash: hashToken(token),
      expiresAtMs,
      ...(capabilityPackIds && { capability_pack_ids: [...capabilityPackIds] })
    }
    this.active.set(slotId, entry)
    return { ...this.summary(entry), token }
  }

  issue(input: { slot_id: string; holder: string; ttl_seconds?: number; replace?: boolean; capability_pack_ids?: string[] }) {
    this.prune(input.slot_id)
    const existing = this.active.get(input.slot_id)
    if (existing && !input.replace) {
      throw new SlotError(
        'slot_lease_active',
        'Slot already has an active lease; use handover_slot_lease or revoke_slot_lease.'
      )
    }
    return this.mint(input.slot_id, input.holder, input.ttl_seconds, input.capability_pack_ids)
  }

  handover(input: {
    slot_id: string
    next_holder?: string | null
    expected_lease_id?: string
    ttl_seconds?: number
    capability_pack_ids?: string[]
  }) {
    this.prune(input.slot_id)
    const previous = this.active.get(input.slot_id)
    if (input.expected_lease_id && previous?.lease_id !== input.expected_lease_id) {
      throw new SlotError('slot_lease_mismatch', 'The expected slot lease is no longer active.')
    }
    this.active.delete(input.slot_id)
    if (!input.next_holder) {
      const generation = (this.generations.get(input.slot_id) ?? 0) + 1
      this.generations.set(input.slot_id, generation)
      return {
        status: 'reclaimed_by_master' as const,
        slot_id: input.slot_id,
        previous_lease_id: previous?.lease_id ?? null,
        previous_holder: previous?.holder ?? null,
        generation
      }
    }
    const minted = this.mint(input.slot_id, input.next_holder, input.ttl_seconds ?? 3600,
      input.capability_pack_ids ?? previous?.capability_pack_ids)
    return {
      status: 'handed_over' as const,
      previous_lease_id: previous?.lease_id ?? null,
      previous_holder: previous?.holder ?? null,
      ...minted
    }
  }

  revoke(input: { slot_id: string; lease_id?: string }) {
    this.prune(input.slot_id)
    const previous = this.active.get(input.slot_id)
    if (input.lease_id && previous?.lease_id !== input.lease_id) {
      throw new SlotError('slot_lease_mismatch', 'The specified slot lease is not active.')
    }
    this.active.delete(input.slot_id)
    return {
      status: 'revoked' as const,
      slot_id: input.slot_id,
      revoked_lease_id: previous?.lease_id ?? null,
      revoked_holder: previous?.holder ?? null
    }
  }

  clearSlot(slotId: string) {
    this.active.delete(slotId)
  }

  list(slotId?: string): SlotLeaseSummary[] {
    this.prune(slotId)
    if (slotId !== undefined) {
      const entry = this.active.get(slotId)
      return entry ? [this.summary(entry)] : []
    }
    return [...this.active.values()].map((entry) => this.summary(entry))
  }

  authenticate(authorizationHeader: string | undefined): SlotScope | null {
    if (!authorizationHeader || !authorizationHeader.startsWith('Bearer ')) return null
    const raw = authorizationHeader.slice('Bearer '.length)
    if (!/^[a-f0-9]{64}$/.test(raw)) return null
    const suppliedHash = hashToken(raw)
    this.prune()
    for (const entry of this.active.values()) {
      if (timingSafeEqual(suppliedHash, entry.tokenHash)) {
        return {
          kind: 'slot',
          slotId: entry.slot_id,
          leaseId: entry.lease_id,
          holder: entry.holder,
          generation: entry.generation,
          ...(entry.capability_pack_ids && { capabilityPackIds: [...entry.capability_pack_ids] })
        }
      }
    }
    return null
  }
}
