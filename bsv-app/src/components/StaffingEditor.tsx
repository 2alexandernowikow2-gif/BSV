'use client';

import { useState } from 'react';
import { Check } from 'lucide-react';
import { sameTaskGroup, type Actor, type Command, type Shift } from '../lib/domain';

export default function StaffingEditor({ shift, actor, busy, locked, run }: {
  shift: Shift;
  actor: Actor;
  busy: boolean;
  locked: boolean;
  run: (command: Command) => Promise<boolean>;
}) {
  const [counts, setCounts] = useState<Record<string, string>>({});
  const groups = shift.tasks.filter((task, index) => shift.tasks.findIndex(candidate => sameTaskGroup(candidate, task)) === index);
  const admin = actor.role === 'admin';

  return <section className="staffing-editor" aria-label="Mitarbeiter je Aufgabe">
    <h3>Mitarbeiter je Aufgabe</h3>
    {groups.map(task => {
      const groupId = task.id;
      const slots = shift.tasks.filter(candidate => sameTaskGroup(candidate, task));
      const count = counts[groupId] ?? String(slots.length);
      const assigned = slots.filter(slot => slot.memberId !== null).length;
      const changed = Number(count) !== slots.length;

      return <div className="staffing-row" key={groupId}>
        <strong>{task.name}</strong>
        <span className="muted">{assigned} / {slots.length} zugewiesen</span>
        {admin ? <label>Anzahl
          <input type="number" min="1" max="20" step="1" value={count} disabled={busy || locked}
            aria-label={`${task.name}: benötigte Mitarbeiter`}
            onChange={event => setCounts(current => ({ ...current, [groupId]: event.target.value }))} />
        </label> : <span>{slots.length} benötigt</span>}
        {admin && changed && <button type="button" className="secondary-button" disabled={busy || locked || !Number.isInteger(Number(count)) || Number(count) < 1 || Number(count) > 20}
          onClick={() => void run({ type: 'setTaskCount', taskId: task.id, count: Number(count) }).then(success => {
            if (success) setCounts(current => { const next = { ...current }; delete next[groupId]; return next; });
          })}>
          <Check size={16} />Speichern
        </button>}
      </div>;
    })}
  </section>;
}