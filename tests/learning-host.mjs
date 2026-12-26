import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { LearningDomain } from '../src/learningDomain.ts'
import { createBridge } from '../src/client/predict.ts'
import { connectLearning } from '../src/client/prefs.ts'

// Exercise DSH's actual schema validation, domain reservation and serialized
// table updates. Only the underlying medium is replaced, never the user's profile.
export function learningHost() {
  const disk = { tables: { preferences: {} }, global: null }
  const writes = []
  const changes = []
  const requests = []
  const backend = { kv: { async open() {
    return {
      async loadAll() { return structuredClone(disk) },
      async putRecord(table, key, value) {
        if (host.rejectWrites) throw new Error('test write failure')
        await Promise.resolve()
        disk.tables[table][key] = structuredClone(value)
        writes.push(disk.tables[table][key])
      },
      async close() { host.closed++ },
    }
  } } }
  const facility = new DomainFacility({
    storage: { backend: { get: () => backend } },
    emit(name, event) { if (name === 'domain/changed') changes.push(event) },
  }, { backend: 'test' })
  const host = {
    facility, writes, changes, requests, rejectWrites: false, closed: 0,
    get state() { return disk.tables.preferences.profile },
    open() { return new LearningDomain({ get: key => key === 'storageDomain' ? facility : undefined }) },
    bridge(domain) {
      const api = { predict: async () => ({ text: '' }),
        observeLearning: signal => domain.observe(signal),
        updateLearning: change => {
          requests.push(structuredClone(change))
          return domain.update(change)
        } }
      return createBridge({ get: () => api })
    },
  }
  return host
}

export const flushLearning = () => new Promise(resolve => setImmediate(resolve))

export async function attachLearning(t) {
  const host = learningHost()
  const domain = host.open()
  const detach = connectLearning(host.bridge(domain))
  t.after(async () => { detach(); await domain.close() })
  await flushLearning()
  return host
}
