import { describe, expect, it } from 'vitest';
import { applyCommand, assignmentReport, DEFAULT_SHIFT_TIMES, demoSeed, deterministicUuid, eligibility, generateShifts, hasOnlyBetriebswartQualification, instant, lastPlanningTimes, localTime, makeShift, memberSeasonStatus, missingQualification, OPTIONAL_TASK_NAMES, overlaps, previewTimes, QUALIFICATION_NAMES, reportMonths, seasonForDate, suggestMonthlyAssignments, TASK_NAMES, taskWindow, type Snapshot, type Shift } from '../src/lib/domain';
import { commandToDatabase, snapshotFromDatabase } from '../src/lib/schedule-serialization';
import { matchesAppOrigin as sameOrigin } from '../src/lib/request-origin';
import { availabilityCounts, isAvailable } from '../src/lib/domain';
import { availabilityDataFromSnapshot, dayMembers, serviceDatesInRange } from '../src/lib/availability';

const now = new Date('2026-01-01T00:00:00Z');
const admin = { memberId: deterministicUuid('admin'), role: 'admin' };
const member = { id: deterministicUuid('member'), name: 'Demo Mitglied', status: 'winter' as const, winterActive: true, summerActive: false, active: true, qualifications: ['Bergstation'] };
const actor = { memberId: member.id, role: 'member' };
const fixture = (shifts: Shift[]): Snapshot => ({ shifts, members: [member], version: 0 });
const shift = () => ({ ...makeShift('2026-01-03', 'early', '09:30', '14:00', ['Bergstation', 'Bügel/Liftaufsicht']), published: true });

describe('Dienstplanung lokal', () => {
  it('nimmt ohne Ausnahme Verfuegbarkeit an und schliesst Ausnahmen aus Entwurfsvorschlaegen aus', () => {
    const draft = { ...shift(),published:false };
    const snapshot = fixture([draft]);
    expect(isAvailable(snapshot,member.id,draft.date)).toBe(true);
    expect(suggestMonthlyAssignments(snapshot,'2026-01',now).length).toBeGreaterThan(0);
    snapshot.availabilityExceptions = [{ memberId:member.id,date:draft.date }];
    expect(suggestMonthlyAssignments(snapshot,'2026-01',now)).toEqual([]);
    expect(draft.tasks.every(task => task.memberId === null)).toBe(true);
    expect(availabilityCounts(snapshot,draft.date)).toEqual({ available:0,total:1 });
    snapshot.activatedMemberIds = [];
    expect(availabilityCounts(snapshot,draft.date)).toEqual({ available:0,total:0 });
  });
  it('waehlt nur existierende Diensttage ab dem heutigen Berliner Datum', () => {
    const days = ['2026-01-01','2026-01-02','2026-01-04'].map(date => ({ date,count:2,published:false,mixed:false,assigned:false }));
    expect(serviceDatesInRange(days,'2026-01-01','2026-01-03',new Date('2026-01-01T23:30:00Z'))).toEqual(['2026-01-02']);
    expect(() => serviceDatesInRange(days,'2026-01-04','2026-01-02',now)).toThrow('Zeitraum');
  });
  it('baut Demo-Verfuegbarkeit aus kommenden nicht abgesagten Diensten auf', () => {
    const published = makeShift('2026-01-03','early','09:30','14:00',['Bergstation']); published.published = true;
    published.tasks[0].memberId = member.id;
    const draft = makeShift('2026-01-03','late','14:00','18:30',['Kasse']);
    draft.tasks[0].memberId = member.id;
    const cancelled = makeShift('2026-01-03','extra','18:30','20:00',['Kasse']); cancelled.cancellation = { cancelledAt:now.toISOString(),cancelledBy:null,reason:null };
    cancelled.tasks[0].memberId = member.id;
    const onlyLift = { ...member,id:deterministicUuid('availability-only-lift'),name:'Nur Betriebswart',qualifications:['Betriebswart'] };
    const inactive = { ...member,id:deterministicUuid('availability-inactive'),name:'Inaktives Mitglied',active:false };
    const snapshot = { ...fixture([published,draft,cancelled]),members:[member,{ ...member,id:deterministicUuid('availability-member'),name:'Weiteres Mitglied' },onlyLift,inactive],availabilityExceptions:[{ memberId:member.id,date:'2026-01-03' }],availabilityConfirmations:[{ memberId:member.id,date:'2026-01-03' }] };
    const data = availabilityDataFromSnapshot(snapshot,member.id,true,now);
    expect(data.days).toEqual([{ date:'2026-01-03',count:2,published:false,mixed:true,assigned:true,assignedMemberIds:[member.id],confirmedMemberIds:[member.id] }]);
    expect(data.exceptions).toEqual([{ memberId:member.id,date:'2026-01-03' }]);
    expect(data.confirmations).toEqual([{ memberId:member.id,date:'2026-01-03' }]);
    expect(dayMembers(data,'2026-01-03').map(candidate => candidate.id)).toEqual([member.id,data.members[1].id]);
    expect(data.members.find(candidate => candidate.id === member.id)?.monthlyServiceCount).toBe(3);
    expect(data.members.find(candidate => candidate.id === data.members[1].id)?.monthlyServiceCount).toBe(0);
  });
  it('generiert Freitag und zwei Wochenenddienste je Tag', () => {
    const result = generateShifts('2026-01-02', '2026-01-04', ['Bergstation']);
    expect(result).toHaveLength(5);
    expect(result[0].tasks).toHaveLength(1);
    expect(result[1].tasks).toHaveLength(3);
    expect(result[2].tasks).toHaveLength(3);
    expect(result[1].tasks.map(task => task.name)).toEqual(TASK_NAMES);
    expect(result[1].tasks.every(task => task.qualification === task.name)).toBe(true);
  });
  it('fügt Bügel/Liftaufsicht nur auf ausdrückliche Auswahl hinzu', () => {
    const shifts = generateShifts('2026-01-03', '2026-01-04', ['Betriebswart'], {}, true);
    expect(shifts[0].tasks.map(task => task.name)).toEqual([...TASK_NAMES, 'Bügel/Liftaufsicht']);
    expect(shifts[0].tasks.at(-1)?.durationMinutes).toBe(120);
  });
  it('fügt den optionalen Bügeldienst mit voller Schichtzeit an allen Diensttagen hinzu', () => {
    const shifts = generateShifts('2026-01-02', '2026-01-04', ['Bergstation'], {}, false, DEFAULT_SHIFT_TIMES, true);
    expect(shifts.map(item => item.tasks.filter(task => task.name === 'Bügeldienst'))).toHaveLength(5);
    expect(shifts.every(item => item.tasks.some(task => task.name === 'Bügeldienst' && task.durationMinutes === null))).toBe(true);
    expect(shifts.find(item => item.kind === 'early')?.tasks.some(task => task.name === 'Bügel/Liftaufsicht')).toBe(false);
  });
  it('verwendet die drei gleichnamigen Standardqualifikationen', () => {
    expect(TASK_NAMES).toEqual(['Betriebswart', 'Kasse', 'Bergstation']);
    expect(QUALIFICATION_NAMES.slice(0, 3)).toEqual(TASK_NAMES);
  });
  it('verlangt eine ausdrueckliche Freitagsauswahl', () => {
    expect(() => generateShifts('2026-01-02', '2026-01-04', [])).toThrow('Standardaufgaben');
  });
  it('uebernimmt die letzten Zeiten je Diensttyp vor dem neuen Zeitraum', () => {
    const previous = makeShift('2026-01-09','friday','18:15','22:15',['Betriebswart']);
    const afterStart = makeShift('2026-01-16','friday','19:00','23:00',['Betriebswart']);
    const times = lastPlanningTimes([previous,afterStart],'2026-01-16');
    expect(times.friday).toEqual({ start:'18:15',end:'22:15' });
    expect(times.early).toEqual(DEFAULT_SHIFT_TIMES.early);
    const generated = generateShifts('2026-01-16','2026-01-18',['Betriebswart'],{},false,times);
    expect(localTime(generated[0].start)).toBe('18:15');
    expect(localTime(generated[1].start)).toBe(times.early.start);
  });
  it('serialisiert Schedule-Zeiten lokal für Supabase und zurück als ISO für den Client', () => {
    const shifts = generateShifts('2026-11-02','2026-11-08',['Betriebswart']);
    const generated = commandToDatabase({ type:'generate',shifts });
    expect(generated.type).toBe('generate');
    if (generated.type !== 'generate') throw new Error('Expected generated schedule command.');
    expect(generated.shifts[0]).not.toHaveProperty('cancellation');
    expect(generated.shifts[0].start).toBe('18:00');
    expect(generated.shifts[0].end).toBe('22:00');
    const loaded = snapshotFromDatabase({ shifts:generated.shifts,members:[],version:1 });
    expect(loaded.shifts[0].start).toBe(shifts[0].start);
    const updated = commandToDatabase({ type:'updateTimes',updates:[{ id:shifts[0].id,start:instant(shifts[0].date,'19:45'),end:instant(shifts[0].date,'23:15') }] });
    expect(updated.type).toBe('updateTimes');
    if (updated.type !== 'updateTimes') throw new Error('Expected time update command.');
    expect(updated.updates[0]).toMatchObject({ start:'19:45',end:'23:15' });
  });
  it('erzeugt stabile gueltige UUIDs', () => {
    expect(deterministicUuid('2026-01-02:friday')).toBe(deterministicUuid('2026-01-02:friday'));
    expect(deterministicUuid('x')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(deterministicUuid('x')).not.toBe(deterministicUuid('y'));
  });
  it('regeneriert idempotent ohne individuelle Zeiten zu ueberschreiben', () => {
    const generated = generateShifts('2026-01-02', '2026-01-04', ['Bergstation']);
    const first = applyCommand(fixture([]), { type: 'generate', shifts: generated }, admin, now).snapshot;
    first.shifts[0].start = instant(first.shifts[0].date, '19:00');
    const second = applyCommand(first, { type: 'generate', shifts: generated }, admin, now).snapshot;
    expect(second.shifts).toHaveLength(5);
    expect(second.shifts[0].start).toBe(first.shifts[0].start);
  });
  it('berechnet volle Schicht und erste 120 Minuten relativ', () => {
    const item = shift();
    expect(taskWindow(item, item.tasks[0]).end).toBe(Date.parse(item.end));
    expect(taskWindow(item, item.tasks[1]).end - taskWindow(item, item.tasks[1]).start).toBe(120 * 60000);
  });
  it('erlaubt angrenzende halboffene Intervalle', () => {
    expect(overlaps({ start: 0, end: 10 }, { start: 10, end: 20 })).toBe(false);
    expect(overlaps({ start: 0, end: 11 }, { start: 10, end: 20 })).toBe(true);
  });
  it('verhindert doppelte Besetzung und Ueberschneidungen', () => {
    const item = shift();
    const first = applyCommand(fixture([item]), { type: 'signup', taskId: item.tasks[0].id }, actor, now).snapshot;
    expect(() => applyCommand(first, { type: 'signup', taskId: item.tasks[0].id }, actor, now)).toThrow('besetzt');
    expect(() => applyCommand(first, { type: 'signup', taskId: item.tasks[1].id }, actor, now)).toThrow('Zeitkonflikt');
  });
  it('verwaltet mehrere Mitarbeiterplaetze pro Aufgabe ohne besetzte Plaetze zu entfernen', () => {
    const item = shift();
    const task = item.tasks[0];
    const second = { ...member, id: deterministicUuid('second-staff'), name: 'Zweites Mitglied' };
    let snapshot: Snapshot = { ...fixture([item]), members: [member, second] };
    snapshot = applyCommand(snapshot, { type: 'setTaskCount', taskId: task.id, count: 2 }, admin, now).snapshot;
    const slots = snapshot.shifts[0].tasks.filter(candidate => candidate.name === task.name);
    expect(slots).toHaveLength(2);
    expect(snapshot.shifts[0].tasks.map(candidate => candidate.name)).toEqual(['Bergstation', 'Bergstation', 'Bügel/Liftaufsicht']);
    snapshot = applyCommand(snapshot, { type: 'assign', taskId: slots[0].id, memberId: member.id }, admin, now).snapshot;
    snapshot = applyCommand(snapshot, { type: 'assign', taskId: slots[1].id, memberId: second.id }, admin, now).snapshot;
    expect(() => applyCommand(snapshot, { type: 'setTaskCount', taskId: task.id, count: 1 }, admin, now)).toThrow('Besetzte Mitarbeiterplaetze');
    expect(() => applyCommand(snapshot, { type: 'setTaskCount', taskId: task.id, count: 0 }, admin, now)).toThrow('zwischen 1 und 20');
    snapshot = applyCommand(snapshot, { type: 'assign', taskId: slots[1].id, memberId: null }, admin, now).snapshot;
    snapshot = applyCommand(snapshot, { type: 'setTaskCount', taskId: task.id, count: 1 }, admin, now).snapshot;
    expect(snapshot.shifts[0].tasks.filter(candidate => candidate.name === task.name)).toHaveLength(1);
    expect(snapshot.shifts[0].tasks.find(candidate => candidate.id === task.id)?.memberId).toBe(member.id);
  });
  it('erlaubt Eintragung ohne Qualifikation und liefert nur einen Hinweis', () => {
    const item = shift(); item.tasks[0].qualification = 'Andere Qualifikation';
    const assigned = applyCommand(fixture([item]), { type: 'signup', taskId: item.tasks[0].id }, actor, now).snapshot;
    expect(assigned.shifts[0].tasks[0].memberId).toBe(member.id);
    expect(missingQualification(item.tasks[0], member)).toBe('Andere Qualifikation');
    expect(() => applyCommand(assigned, { type: 'updateMember', member: { ...member, email: null, qualifications: [] } }, admin, now)).not.toThrow();
  });
  it('entzieht Mitgliedern administrativen Zugriff', () => {
    expect(() => applyCommand(fixture([]), { type: 'create', shift: shift() }, actor, now)).toThrow('Administration');
  });
  it('zieht nur eigene zukuenftige Dienste zurueck und protokolliert einmal', () => {
    const item = shift(); item.tasks[0].memberId = member.id;
    const result = applyCommand(fixture([item]), { type: 'withdraw', taskId: item.tasks[0].id }, actor, now, 'demo@example.invalid');
    expect(result.notifications).toHaveLength(1);
    expect(result.notifications[0].status).toBe('Demo: kein Versand');
    expect(() => applyCommand(result.snapshot, { type: 'withdraw', taskId: item.tasks[0].id }, actor, now)).toThrow('eigene');
    expect(() => applyCommand(fixture([item]), { type: 'withdraw', taskId: item.tasks[0].id }, actor, new Date(item.start))).toThrow('begonnen');
  });
  it('loescht nur zukuenftige Entwuerfe und erhaelt freigegebene Dienste als Absagen', () => {
    const draft = makeShift('2026-01-03', 'early', '09:30', '14:00', ['Bergstation']);
    const removed = applyCommand(fixture([draft]), { type: 'deleteDraft', shiftId: draft.id }, admin, now).snapshot;
    expect(removed.shifts).toHaveLength(0);

    const published = shift(); published.tasks[0].memberId = member.id;
    const cancelled = applyCommand(fixture([published]), { type: 'cancelShift', shiftId: published.id, reason: 'Schlechtes Wetter' }, admin, now).snapshot;
    expect(cancelled.shifts[0].cancellation).toMatchObject({ cancelledBy: admin.memberId, reason: 'Schlechtes Wetter' });
    expect(cancelled.shifts[0].tasks[0].memberId).toBe(member.id);
    expect(eligibility(cancelled, cancelled.shifts[0], cancelled.shifts[0].tasks[1], member, now)).toContain('abgesagt');
    expect(() => applyCommand(cancelled, { type: 'withdraw', taskId: published.tasks[0].id }, actor, now)).toThrow('abgesagt');
    expect(() => applyCommand(fixture([published]), { type: 'deleteDraft', shiftId: published.id }, admin, now)).toThrow('absagen');

    const reactivated = applyCommand(cancelled, { type: 'reactivateShift', shiftId: published.id }, admin, now).snapshot;
    expect(reactivated.shifts[0].cancellation).toBeNull();
  });
  it('laesst Admins freigegebene Dienste auch in abgeschlossenen Monaten absagen', () => {
    const item = shift(); item.tasks[0].memberId = member.id;
    const snapshot = { ...fixture([item]), planningPeriods: { '2026-01': 'closed' as const } };
    const cancelled = applyCommand(snapshot, { type: 'cancelShift', shiftId: item.id, reason: null }, admin, now).snapshot;
    expect(cancelled.shifts[0].cancellation?.reason).toBeNull();
    expect(() => applyCommand(snapshot, { type: 'deleteDraft', shiftId: item.id }, admin, now)).toThrow('Freigegebene');
  });
  it('zaehlt abgesagte Dienste nicht in Besetzungsberichten und Monatsabschluss', () => {
    const item = shift(); item.tasks[0].memberId = member.id;
    item.cancellation = { cancelledAt: now.toISOString(), cancelledBy: admin.memberId, reason: 'Wetter' };
    const snapshot = { ...fixture([item]), planningPeriods: { '2026-01': 'open' as const } };
    expect(assignmentReport(snapshot, ['2026-01'])[0].total).toBe(0);
    const closed = applyCommand(snapshot, { type: 'monthPhase', month: '2026-01', phase: 'closed' }, admin, now).snapshot;
    expect(closed.planningPeriods?.['2026-01']).toBe('closed');
  });
  it('aendert historische Zeiten nicht', () => {
    const item = shift();
    expect(() => applyCommand(fixture([item]), { type: 'updateTimes', updates: [{ id: item.id, start: instant(item.date, '10:00'), end: instant(item.date, '14:00') }] }, admin, new Date('2026-02-01'))).toThrow('schreibgeschuetzt');
  });
  it('verhindert zu kurze Schichten und liefert eine konfliktfreie Vorschau', () => {
    const item = shift();
    expect(previewTimes(fixture([item]), [{ id: item.id, start: instant(item.date, '10:00'), end: instant(item.date, '11:00') }], admin, now)[0]).toContain('Aufgabendauer');
    expect(previewTimes(fixture([item]), [{ id: item.id, start: instant(item.date, '10:00'), end: instant(item.date, '14:00') }], admin, now)).toEqual([]);
  });
  it('rollt konfligierende Bulk-Aenderungen vollstaendig zurueck', () => {
    const early = shift(); early.tasks[0].memberId = member.id;
    const late = makeShift(early.date, 'late', '14:00', '18:30', ['Bergstation']); late.tasks[0].memberId = member.id;
    const original = fixture([early, late]);
    expect(() => applyCommand(original, { type: 'updateTimes', updates: [{ id: early.id, start: early.start, end: instant(early.date, '15:00') }] }, admin, now)).toThrow('Zeitkonflikt');
    expect(original.shifts[0].end).toBe(instant(early.date, '14:00'));
    expect(original.version).toBe(0);
  });
  it('unterstuetzt beliebige Wochentage', () => {
    const extra = makeShift('2026-01-06', 'extra', '16:00', '19:00', ['Materialausgabe'], 'Zusatzdienst');
    expect(applyCommand(fixture([]), { type: 'create', shift: extra }, admin, now).snapshot.shifts[0].date).toBe('2026-01-06');
  });
  it('beruecksichtigt Berliner Sommerzeit und lehnt die DST-Luecke ab', () => {
    expect(instant('2026-01-03', '09:30')).toBe('2026-01-03T08:30:00.000Z');
    expect(instant('2026-07-03', '09:30')).toBe('2026-07-03T07:30:00.000Z');
    expect(() => instant('2026-03-29', '02:30')).toThrow('existiert nicht');
  });
  it('behaelt Rollen beim Bearbeiten von Mitgliedern', () => {
    const original = { ...fixture([]), members: [{ ...member, role: 'admin' }] };
    const result = applyCommand(original, { type: 'updateMember', member: { ...member, name: 'Demo Bearbeitet', email: null } }, admin, now).snapshot;
    expect(result.members[0].role).toBe('admin');
  });
  it('erstellt aktuelle und naechste Monatsdaten ausschliesslich als Demo', () => {
    const result = demoSeed(new Date('2026-10-10T12:00:00Z'));
    expect(new Set(result.shifts.map(item => item.date.slice(0, 7)))).toEqual(new Set(['2026-10', '2026-11']));
    expect(result.members.every(item => item.name.startsWith('Demo'))).toBe(true);
  });
  it('verteilt Monatsvorschlaege zuerst an Mitglieder mit weniger Diensten', () => {
    const other = { ...member, id: deterministicUuid('other'), name: 'Anderes Mitglied' };
    const first = makeShift('2026-01-03', 'early', '09:30', '14:00', ['Bergstation']);
    const second = makeShift('2026-01-04', 'early', '09:30', '14:00', ['Bergstation']);
    first.published = true; second.published = true; first.tasks[0].memberId = member.id;
    const proposals = suggestMonthlyAssignments({ shifts: [first, second], members: [member, other], version: 0 }, '2026-01', now);
    expect(proposals).toHaveLength(1);
    expect(proposals[0].memberId).toBe(other.id);
  });
  it('schliesst reine Betriebswarte aus Vorschlaegen und manueller Dienstzuweisung aus', () => {
    const onlyLift = { ...member,id:deterministicUuid('only-betriebswart'),qualifications:['Betriebswart'] };
    const qualified = { ...member,id:deterministicUuid('multi-qualified'),qualifications:['Betriebswart','Kasse'] };
    const item = makeShift('2026-01-03','early','09:30','14:00',['Kasse']);
    const snapshot: Snapshot = { shifts:[item],members:[onlyLift,qualified],version:0 };
    expect(hasOnlyBetriebswartQualification(onlyLift)).toBe(true);
    expect(hasOnlyBetriebswartQualification(qualified)).toBe(false);
    expect(suggestMonthlyAssignments(snapshot,'2026-01',now).map(suggestion => suggestion.memberId)).toEqual([qualified.id]);
    expect(() => applyCommand(snapshot,{ type:'assign',taskId:item.tasks[0].id,memberId:onlyLift.id },admin,now)).toThrow('ausschliesslicher Betriebswart');
    const published = { ...item,published:true };
    expect(() => applyCommand({ ...snapshot,shifts:[published] },{ type:'signup',taskId:item.tasks[0].id },{ memberId:onlyLift.id,role:'member' },now)).toThrow('ausschliesslicher Betriebswart');
  });
  it('priorisiert bestaetigte Verfuegbarkeit vor offener Standardverfuegbarkeit', () => {
    const openMember = { ...member,id:deterministicUuid('availability-open'),name:'A Offene Verfuegbarkeit' };
    const confirmedMember = { ...member,id:deterministicUuid('availability-confirmed'),name:'Z Bestaetigte Verfuegbarkeit' };
    const item = makeShift('2026-01-03','early','09:30','14:00',['Bergstation']);
    const snapshot: Snapshot = { shifts:[item],members:[openMember,confirmedMember],version:0,availabilityConfirmations:[{ memberId:confirmedMember.id,date:item.date }] };
    expect(suggestMonthlyAssignments(snapshot,'2026-01',now)[0].memberId).toBe(confirmedMember.id);
  });
  it('priorisiert einen ersten Monatseinsatz vor passender Qualifikation', () => {
    const other = { ...member,id:deterministicUuid('fairness-new'),name:'Ohne Einsatz',qualifications:[] };
    const assigned = makeShift('2026-01-03','early','09:30','14:00',['Bergstation']);
    assigned.tasks[0].memberId = member.id;
    const draft = makeShift('2026-01-04','early','09:30','14:00',['Bergstation']);
    const proposals = suggestMonthlyAssignments({shifts:[assigned,draft],members:[member,other],version:0},'2026-01',now);
    expect(proposals[0].memberId).toBe(other.id);
    expect(proposals[0].missingQualification).toBe('Bergstation');
  });
  it('loescht ausgewaehlte Entwuerfe atomar und schuetzt freigegebene Dienste', () => {
    const first = makeShift('2026-01-03','early','09:30','14:00',['Kasse']);
    const second = makeShift('2026-01-04','early','09:30','14:00',['Kasse']);
    const published = { ...makeShift('2026-01-05','early','09:30','14:00',['Kasse']),published:true };
    const snapshot = fixture([first,second,published]);
    expect(applyCommand(snapshot,{type:'deleteDrafts',ids:[first.id,second.id]},admin,now).snapshot.shifts).toEqual([published]);
    expect(() => applyCommand(snapshot,{type:'deleteDrafts',ids:[first.id,published.id]},admin,now)).toThrow('Freigegebene');
    expect(() => applyCommand(snapshot,{type:'deleteDrafts',ids:[]},admin,now)).toThrow('Entwurfsauswahl');
    expect(() => applyCommand(snapshot,{type:'deleteDrafts',ids:[first.id,first.id]},admin,now)).toThrow('Entwurfsauswahl');
    expect(snapshot.shifts).toHaveLength(3);
  });
  it('verwirft nur die konkrete Kombination und schlaegt eine Alternative ohne Zuweisung vor', () => {
    const other = { ...member,id:deterministicUuid('alternative'),name:'Zweite Person',qualifications:[] };
    const draft = makeShift('2026-01-04','early','09:30','14:00',['Bergstation']);
    const snapshot = {shifts:[draft],members:[member,other],version:0};
    const dismissed = [{taskId:draft.tasks[0].id,memberId:member.id}];
    expect(suggestMonthlyAssignments(snapshot,'2026-01',now,dismissed)[0].memberId).toBe(other.id);
    expect(suggestMonthlyAssignments(snapshot,'2026-01',now,[...dismissed,{taskId:draft.tasks[0].id,memberId:other.id}])).toEqual([]);
    expect(draft.tasks[0].memberId).toBeNull();
    expect(suggestMonthlyAssignments(snapshot,'2026-01',now)[0].memberId).toBe(member.id);
  });
  it('bevorzugt bei gleichem Monatsstand keinen Vormonatseinsatz und danach die laengste Pause', () => {
    const other = { ...member,id:deterministicUuid('fairness-history'),name:'Zweite Person',qualifications:[] };
    const history = makeShift('2025-12-20','early','09:30','14:00',['Bergstation']);
    history.tasks[0].memberId = member.id;
    const first = makeShift('2026-01-02','early','09:30','14:00',['Bergstation']);
    first.tasks[0].memberId = member.id;
    const second = makeShift('2026-01-03','early','09:30','14:00',['Bergstation']);
    second.tasks[0].memberId = other.id;
    const draft = makeShift('2026-01-04','early','09:30','14:00',['Bergstation']);
    const snapshot = {shifts:[history,first,second,draft],members:[member,other],version:0};
    expect(suggestMonthlyAssignments(snapshot,'2026-01',now)[0].memberId).toBe(other.id);
    history.date = '2025-11-20'; history.start = instant(history.date,'09:30'); history.end = instant(history.date,'14:00');
    expect(suggestMonthlyAssignments(snapshot,'2026-01',now)[0].memberId).toBe(member.id);
  });
  it('verteilt virtuelle Vorschlaege gleichmaessig und ignoriert abgesagte Einsaetze', () => {
    const other = { ...member,id:deterministicUuid('fairness-round'),name:'Andere Person',qualifications:[] };
    const drafts = [2,3,4,5].map(day => makeShift(`2026-01-0${day}`,'early','09:30','14:00',['Bergstation']));
    const cancelled = makeShift('2026-01-01','early','09:30','14:00',['Bergstation']);
    cancelled.tasks[0].memberId = other.id;
    cancelled.cancellation = {cancelledAt:now.toISOString(),cancelledBy:null,reason:null};
    const snapshot = {shifts:[cancelled,...drafts],members:[member,other],version:0};
    const proposals = suggestMonthlyAssignments(snapshot,'2026-01',now);
    expect(proposals.filter(item => item.memberId === member.id)).toHaveLength(2);
    expect(proposals.filter(item => item.memberId === other.id)).toHaveLength(2);
    expect(drafts.every(item => item.tasks[0].memberId === null)).toBe(true);
  });
  it('verwaltet Saisonstatus getrennt von Dienstzugang', () => {
    const summer = { ...member, status: 'summer' as const, winterActive: false, summerActive: true, active: true };
    expect(eligibility(fixture([]), shift(), shift().tasks[0], summer, now)).toBeNull();
    const inactive = { ...member, status: 'inactive' as const, winterActive: false, summerActive: false, active: true };
    expect(eligibility(fixture([]), shift(), shift().tasks[0], inactive, now)).toBeNull();
    const result = applyCommand(fixture([]), { type: 'updateMember', member: { ...member, email: null, winterActive: false, summerActive: false } }, admin, now).snapshot;
    expect(result.members[0].status).toBe('inactive');
    expect(result.members[0].active).toBe(true);
    expect(result.members[0].winterActive).toBe(false);
    expect(result.members[0].summerActive).toBe(false);
  });
  it('laesst inaktive Mitglieder sich weiterhin selbst fuer Dienste eintragen', () => {
    const item = shift();
    const updated = applyCommand(fixture([item]), { type: 'updateMember', member: { ...member, email: null, winterActive: false, summerActive: false } }, admin, now).snapshot;
    expect(updated.members[0].active).toBe(true);
    const joined = applyCommand(updated, { type: 'signup', taskId: item.tasks[0].id }, actor, now).snapshot;
    expect(joined.shifts[0].tasks[0].memberId).toBe(member.id);
  });
  it('wendet die Saisonwechsel am 15. November und 15. Maerz an', () => {
    expect(seasonForDate('2026-03-15')).toBe('winter');
    expect(seasonForDate('2026-03-16')).toBe('summer');
    expect(seasonForDate('2026-11-14')).toBe('summer');
    expect(seasonForDate('2026-11-15')).toBe('winter');
  });
  it('schlaegt nur Mitglieder der passenden Saison vor', () => {
    const winter = { ...member, id: deterministicUuid('winter') };
    const summer = { ...member, id: deterministicUuid('summer'), status: 'summer' as const, winterActive: false, summerActive: true };
    const inactive = { ...member, id: deterministicUuid('inactive'), status: 'inactive' as const, winterActive: false, summerActive: false };
    const item = makeShift('2026-01-03', 'early', '09:30', '14:00', ['Bergstation']);
    item.published = true;
    const proposals = suggestMonthlyAssignments({ shifts: [item], members: [winter, summer, inactive], version: 0 }, '2026-01', now);
    expect(proposals.map(proposal => proposal.memberId)).toEqual([winter.id]);
  });
  it('bevorzugt bei automatischen Vorschlaegen Mitglieder mit passender Qualifikation', () => {
    const qualified = { ...member, id: deterministicUuid('qualified'), name: 'Qualifiziert', qualifications: ['Bergstation'] };
    const unqualified = { ...member, id: deterministicUuid('unqualified'), name: 'Nicht qualifiziert', qualifications: [] };
    const item = makeShift('2026-01-03', 'early', '09:30', '14:00', ['Bergstation']);
    item.published = true;
    const proposals = suggestMonthlyAssignments({ shifts: [item], members: [unqualified, qualified], version: 0 }, '2026-01', now);
    expect(proposals[0].memberId).toBe(qualified.id);
    expect(proposals[0].missingQualification).toBeNull();
  });
  it('bildet beide angehakten Saisons als Winter und Sommer ab', () => {
    expect(memberSeasonStatus({ winterActive: true, summerActive: true })).toBe('both');
    expect(memberSeasonStatus({ winterActive: true, summerActive: false })).toBe('winter');
    expect(memberSeasonStatus({ winterActive: false, summerActive: true })).toBe('summer');
    expect(memberSeasonStatus({ winterActive: false, summerActive: false })).toBe('inactive');
  });
  it('beruecksichtigt doppelt aktive Mitglieder in beiden Saisonpools', () => {
    const dual = { ...member, id: deterministicUuid('dual'), status: 'both' as const, winterActive: true, summerActive: true };
    const winterShift = makeShift('2026-01-03', 'early', '09:30', '14:00', ['Winteraufgabe']);
    const summerShift = makeShift('2026-06-06', 'early', '09:30', '14:00', ['Sommeraufgabe']);
    winterShift.published = true; summerShift.published = true;
    const suggestions = suggestMonthlyAssignments({ shifts: [winterShift, summerShift], members: [dual], version: 0 }, '2026', now);
    expect(suggestions.map(item => item.memberId)).toEqual([dual.id, dual.id]);
  });
  it('ermittelt 1 bis 12 letzte Kalendermonate inklusive aktuellem Monat', () => {
    expect(reportMonths(3, new Date('2026-10-11T12:00:00Z'))).toEqual(['2026-08', '2026-09', '2026-10']);
    expect(reportMonths(1, new Date('2026-01-11T12:00:00Z'))).toEqual(['2026-01']);
    expect(reportMonths(13, new Date('2026-01-11T12:00:00Z'))).toHaveLength(12);
  });
  it('wertet besetzte Einzelaufgaben pro Mitarbeiter inklusive inzwischen Inaktiver aus', () => {
    const inactive = { ...member, id: deterministicUuid('former-member'), name: 'Ehemalig', status: 'inactive' as const, winterActive: false, active: true };
    const previousMonth = makeShift('2026-09-05', 'early', '09:30', '14:00', ['Kasse', 'Bergstation']);
    const currentMonth = makeShift('2026-10-03', 'early', '09:30', '14:00', ['Kasse']);
    previousMonth.tasks[0].memberId = member.id;
    previousMonth.tasks[1].memberId = inactive.id;
    currentMonth.tasks[0].memberId = member.id;
    const rows = assignmentReport({ shifts: [previousMonth, currentMonth], members: [member, inactive], version: 0 }, ['2026-09', '2026-10']);
    expect(rows[0]).toMatchObject({ member: { id: member.id }, total: 2, average: 1, monthly: { '2026-09': 1, '2026-10': 1 } });
    expect(rows[1]).toMatchObject({ member: { id: inactive.id }, total: 1, average: 0.5, monthly: { '2026-09': 1, '2026-10': 0 } });
  });
  it('öffnet Monatsstatus beim Veröffentlichen und schliesst erst vollständig besetzte Monate', () => {
    const item = makeShift('2026-01-03', 'early', '09:30', '14:00', ['Bergstation']);
    let snapshot = fixture([item]);
    snapshot = applyCommand(snapshot, { type: 'publish', ids: [item.id] }, admin, now, 'demo@example.invalid').snapshot;
    expect(snapshot.planningPeriods?.['2026-01']).toBe('open');
    expect(() => applyCommand(snapshot, { type: 'monthPhase', month: '2026-01', phase: 'closed' }, admin, now)).toThrow('besetzt');
    snapshot.shifts[0].tasks[0].memberId = member.id;
    snapshot = applyCommand(snapshot, { type: 'monthPhase', month: '2026-01', phase: 'closed' }, admin, now).snapshot;
    expect(snapshot.planningPeriods?.['2026-01']).toBe('closed');
    expect(() => applyCommand(snapshot, { type: 'assign', taskId: item.tasks[0].id, memberId: null }, admin, now)).toThrow('schreibgeschuetzt');
    snapshot = applyCommand(snapshot, { type: 'monthPhase', month: '2026-01', phase: 'open' }, admin, now).snapshot;
    expect(snapshot.planningPeriods?.['2026-01']).toBe('open');
  });

  it('akzeptiert lokale Loopback-Varianten als gleichen Ursprung', () => {
    expect(sameOrigin(new Request('http://127.0.0.1:3008/api/login', { headers: { origin: 'http://localhost:3008' } }))).toBe(true);
    expect(sameOrigin(new Request('http://localhost:3008/api/login', { headers: { referer: 'http://127.0.0.1:3008/' } }))).toBe(true);
  });
  it('verwendet APP_URL auch hinter einem internen Serverhost', () => {
    expect(sameOrigin(new Request('http://localhost:3000/api/login', { headers: { origin: 'http://127.0.0.1:3008' } }), 'http://127.0.0.1:3008')).toBe(true);
  });
  it('lehnt fremde Origins, Protokolle, Ports und fehlende Herkunft ab', () => {
    for (const origin of ['http://example.com:3008', 'https://localhost:3008', 'http://localhost:3009', 'null']) {
      expect(sameOrigin(new Request('http://127.0.0.1:3008/api/login', { headers: { origin, referer: 'http://127.0.0.1:3008/' } }))).toBe(false);
    }
    expect(sameOrigin(new Request('http://127.0.0.1:3008/api/login'))).toBe(false);
  });
});