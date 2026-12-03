import { hasOnlyBetriebswartQualification, localDate, seasonForDate, type AvailabilityException, type Snapshot } from './domain';

export type AvailabilityMember = { id: string; name: string; active: boolean; winterActive: boolean; summerActive: boolean; qualifications: string[]; monthlyServiceCount: number };
export type AvailabilityDay = { date: string; count: number; published: boolean; mixed: boolean; assigned: boolean; assignedMemberIds?: string[]; confirmedMemberIds?: string[] };
export type AvailabilityData = { memberId: string; admin: boolean; members: AvailabilityMember[]; days: AvailabilityDay[]; exceptions: AvailabilityException[]; confirmations: AvailabilityException[] };
export function availabilityDataFromSnapshot(snapshot: Snapshot, memberId: string, admin: boolean, now = new Date()): AvailabilityData {
  const grouped = new Map<string, typeof snapshot.shifts>();
  for (const shift of snapshot.shifts) {
    if (shift.date < localDate(now) || shift.cancellation) continue;
    grouped.set(shift.date, [...(grouped.get(shift.date) ?? []), shift]);
  }
  const month = localDate(now).slice(0,7);
  const serviceCounts = new Map(snapshot.members.map(member => [member.id,0]));
  for (const shift of snapshot.shifts) {
    if (!shift.date.startsWith(month)) continue;
    for (const assignedMemberId of new Set(shift.tasks.flatMap(task => task.memberId ? [task.memberId] : []))) {
      serviceCounts.set(assignedMemberId,(serviceCounts.get(assignedMemberId) ?? 0) + 1);
    }
  }
  const members = snapshot.members.map(member => ({ id: member.id, name: member.name, active:member.active, winterActive: member.winterActive, summerActive: member.summerActive, qualifications: member.qualifications ?? [], monthlyServiceCount:serviceCounts.get(member.id) ?? 0 }));
  const days = [...grouped].sort(([first], [second]) => first.localeCompare(second)).map(([date, shifts]) => {
    const publication = shifts.map(shift => shift.published);
    const assignedMemberIds = [...new Set(shifts.flatMap(shift => shift.tasks.flatMap(task => task.memberId ? [task.memberId] : [])))];
    return {
      date,
      count: shifts.length,
      published: publication.every(Boolean),
      mixed: publication.some(Boolean) && publication.some(published => !published),
      assigned: shifts.some(shift => shift.tasks.some(task => task.memberId === memberId)),
      ...(admin ? { assignedMemberIds } : {}),
      confirmedMemberIds: (snapshot.availabilityConfirmations ?? []).filter(entry => entry.date === date).map(entry => entry.memberId),
    };
  });
  return { memberId, admin, members, days, exceptions: snapshot.availabilityExceptions ?? [], confirmations:snapshot.availabilityConfirmations ?? [] };
}
export function serviceDatesInRange(days: AvailabilityDay[], from: string, to: string, now = new Date()): string[] {
  if (!from || !to || from > to) throw new Error('Bitte einen gueltigen Zeitraum waehlen.');
  return days.filter(day => day.date >= localDate(now) && day.date >= from && day.date <= to).map(day => day.date);
}
export function dayMembers(data: AvailabilityData, date: string): AvailabilityMember[] {
  return data.members.filter(member => member.active && !hasOnlyBetriebswartQualification(member)
    && (seasonForDate(date) === 'winter' ? member.winterActive : member.summerActive));
}