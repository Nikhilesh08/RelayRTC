import { MongoClient } from 'mongodb'
import { randomUUID } from 'node:crypto'

export type User = { _id: string; email: string; name: string; hash: string }
export type Meeting = {
  _id: string; title: string; owner: string; capacity: number
  createdAt: number; startedAt?: number; endedAt?: number; waiting: boolean; locked: boolean; banned?: string[]
}
export type Attendance = { _id: string; code: string; name: string; userId?: string; joinedAt: number; leftAt?: number }
export type Audit = { code: string; actor: string; action: string; target?: string; time: number }

export async function createStore(uri?: string) {
  const client = uri ? new MongoClient(uri, { serverSelectionTimeoutMS: 8000 }) : undefined
  const db = client ? (await client.connect()).db('relayrtc') : undefined
  const users = db?.collection<User>('users')
  const meetings = db?.collection<Meeting>('meetings')
  const attendance = db?.collection<Attendance>('attendance')
  const audit = db?.collection<Audit>('moderation')
  await Promise.all([
    users?.createIndex({ email: 1 }, { unique: true }),
    meetings?.createIndex({ owner: 1, createdAt: -1 }),
    attendance?.createIndex({ code: 1 }),
    attendance?.createIndex({ userId: 1, joinedAt: -1 }),
    audit?.createIndex({ code: 1, time: -1 }),
  ])
  const memUsers = new Map<string, User>()
  const memMeetings = new Map<string, Meeting>()
  const memAttendance = new Map<string, Attendance>()
  const revoked = db?.collection<{ _id: string; expires: Date }>('revoked')
  await revoked?.createIndex({ expires: 1 }, { expireAfterSeconds: 0 })
  const sessions = new Map<string, number>()
  return {
    async close() { await client?.close() },
    async revoke(id: string, expires: number) {
      if (revoked) await revoked.updateOne({ _id: id }, { $set: { expires: new Date(expires) } }, { upsert: true })
      else sessions.set(id, expires)
    },
    async revoked(id: string) {
      if (revoked) return Boolean(await revoked.findOne({ _id: id }))
      for (const [key, end] of sessions) if (end <= Date.now()) sessions.delete(key)
      return sessions.has(id)
    },
    async getUser(id: string) { return users ? users.findOne({ _id: id }) : memUsers.get(id) },
    async getByEmail(email: string) {
      return users ? users.findOne({ email }) : [...memUsers.values()].find(user => user.email === email)
    },
    async addUser(data: Omit<User, '_id'>) {
      const user = { ...data, _id: randomUUID() }
      if (users) await users.insertOne(user)
      else {
        if ([...memUsers.values()].some(item => item.email === user.email)) {
          throw Object.assign(new Error('Duplicate account'), { code: 11000 })
        }
        memUsers.set(user._id, user)
      }
      return user
    },
    async updateName(id: string, name: string) {
      if (users) await users.updateOne({ _id: id }, { $set: { name } })
      else { const user = memUsers.get(id); if (user) user.name = name }
    },
    async getMeeting(code: string) {
      const meeting = meetings ? await meetings.findOne({ _id: code }) : memMeetings.get(code)
      return meeting && { ...meeting }
    },
    async addMeeting(meeting: Meeting) {
      if (meetings) await meetings.insertOne(meeting)
      else memMeetings.set(meeting._id, { ...meeting })
    },
    async saveMeeting(meeting: Meeting) {
      if (meetings) await meetings.replaceOne({ _id: meeting._id }, meeting)
      else memMeetings.set(meeting._id, { ...meeting })
    },
    async joined(entry: Attendance) {
      if (attendance) await attendance.updateOne({ _id: entry._id }, { $setOnInsert: entry }, { upsert: true })
      else if (!memAttendance.has(entry._id)) memAttendance.set(entry._id, { ...entry })
    },
    async left(id: string) {
      const leftAt = Date.now()
      if (attendance) await attendance.updateOne({ _id: id }, { $set: { leftAt } })
      else { const entry = memAttendance.get(id); if (entry) entry.leftAt = leftAt }
    },
    async log(event: Audit) { await audit?.insertOne(event) },
    async history(userId: string) {
      const entries = attendance
        ? await attendance.find({ userId }).sort({ joinedAt: -1 }).limit(100).toArray()
        : [...memAttendance.values()].filter(entry => entry.userId === userId)
      const ids = entries.map(entry => entry.code)
      const records = meetings
        ? await meetings.find({ $or: [{ owner: userId }, { _id: { $in: ids } }] }).sort({ createdAt: -1 }).limit(50).toArray()
        : [...memMeetings.values()].filter(item => item.owner === userId || ids.includes(item._id))
          .sort((a, b) => b.createdAt - a.createdAt).slice(0, 50)
      const codes = records.map(record => record._id)
      const people = attendance ? await attendance.aggregate<{ _id: string; count: number }>([
        { $match: { code: { $in: codes } } }, { $group: { _id: '$code', count: { $sum: 1 } } },
      ]).toArray() : undefined
      return records.map(({ owner, banned: _banned, ...record }) => ({
        ...record,
        host: owner === userId,
        participantCount: people ? people.find(item => item._id === record._id)?.count ?? 0
          : [...memAttendance.values()].filter(entry => entry.code === record._id).length,
      }))
    },
  }
}

export type Store = Awaited<ReturnType<typeof createStore>>
