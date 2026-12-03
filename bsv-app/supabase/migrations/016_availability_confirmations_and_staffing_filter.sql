begin;

create table public.availability_confirmations (
  member_id uuid not null references public.members(id) on delete cascade,
  date date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(member_id,date)
);
create index availability_confirmations_date on public.availability_confirmations(date);
alter table public.availability_confirmations enable row level security;
revoke all on public.availability_confirmations from public,anon,authenticated,service_role;
create trigger availability_confirmation_guard before insert or delete on public.availability_confirmations
  for each row execute function bsv_private.guard_availability();

create or replace function public.set_availability(target_member_id uuid, service_dates date[], available boolean) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare actor public.members; service_date date;
begin
  actor := bsv_private.actor();
  if target_member_id is null or (actor.role <> 'admin' and actor.id <> target_member_id) then
    raise exception 'Nur eigene Meldungen sind aenderbar.' using errcode = '42501';
  end if;
  if available is null or coalesce(cardinality(service_dates),0) not between 1 and 1000 then
    raise exception 'Diensttage erforderlich.' using errcode = '22023';
  end if;
  perform 1 from public.schedule_state where id = 1 for update;
  if not exists(select 1 from public.members where id = target_member_id and account_status = 'aktiv' and archived_at is null) then
    raise exception 'Aktiviertes Mitglied erforderlich.' using errcode = '22023';
  end if;
  foreach service_date in array service_dates loop
    if service_date is null or not bsv_private.availability_day_exists(service_date) then
      raise exception 'Nur heutige und kommende Diensttage sind aenderbar.' using errcode = '22023';
    end if;
    if available then
      delete from public.availability_exceptions where member_id = target_member_id and date = service_date;
      insert into public.availability_confirmations(member_id,date) values(target_member_id,service_date)
        on conflict(member_id,date) do update set updated_at = statement_timestamp();
    else
      delete from public.availability_confirmations where member_id = target_member_id and date = service_date;
      insert into public.availability_exceptions(member_id,date) values(target_member_id,service_date) on conflict do nothing;
    end if;
  end loop;
end;
$$;

create or replace function public.load_availability() returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare actor public.members;
begin
  actor := bsv_private.actor();
  return jsonb_build_object('memberId',actor.id,'admin',actor.role = 'admin',
    'members',coalesce((select jsonb_agg(jsonb_build_object('id',member.id,'name',member.name,'active',true,'winterActive',member.winter_active,'summerActive',member.summer_active,
      'qualifications',member.qualifications,'monthlyServiceCount',(select count(*) from public.schedule_state schedule
        cross join lateral jsonb_array_elements(schedule.data) entry(shift)
        where (entry.shift->>'date')::date >= date_trunc('month',statement_timestamp() at time zone 'Europe/Berlin')::date
          and (entry.shift->>'date')::date < (date_trunc('month',statement_timestamp() at time zone 'Europe/Berlin') + interval '1 month')::date
          and exists(select 1 from jsonb_array_elements(entry.shift->'tasks') task where task->>'memberId' = member.id::text)
          )) order by member.name)
      from public.members member where member.account_status = 'aktiv' and member.archived_at is null
        and member.email is not null and member.user_id is not null),'[]'::jsonb),
    'exceptions',coalesce((select jsonb_agg(jsonb_build_object('memberId',member_id,'date',date)) from public.availability_exceptions),'[]'::jsonb),
    'confirmations',coalesce((select jsonb_agg(jsonb_build_object('memberId',member_id,'date',date)) from public.availability_confirmations),'[]'::jsonb),
    'days',coalesce((select jsonb_agg(day order by day->>'date') from (
      select jsonb_build_object('date',entry.service_date,'count',count(*),
        'published',bool_and((shift->>'published')::boolean),
        'mixed',bool_or((shift->>'published')::boolean) <> bool_and((shift->>'published')::boolean),
        'assigned',bool_or(exists(select 1 from jsonb_array_elements(shift->'tasks') task where task->>'memberId' = actor.id::text)),
        'confirmedMemberIds',coalesce((select jsonb_agg(confirmation.member_id order by confirmation.member_id)
          from public.availability_confirmations confirmation where confirmation.date = entry.service_date),'[]'::jsonb),
        'assignedMemberIds',case when actor.role = 'admin' then (
          select coalesce(jsonb_agg(distinct task->>'memberId'),'[]'::jsonb)
          from public.schedule_state source cross join lateral jsonb_array_elements(source.data) services(service)
          cross join lateral jsonb_array_elements(service->'tasks') tasks(task)
          where service->>'date' = entry.service_date::text and task->>'memberId' is not null
            and not exists(select 1 from public.shift_cancellations cancellation where cancellation.shift_id = service->>'id'
              and (cancellation.reactivated_at is null or cancellation.reactivated_at < cancellation.cancelled_at))
        ) else jsonb_build_array(actor.id) end) as day
      from public.schedule_state state cross join lateral
        (select value as shift,(value->>'date')::date as service_date from jsonb_array_elements(state.data)) entry
      where (shift->>'date')::date >= (statement_timestamp() at time zone 'Europe/Berlin')::date
        and not exists(select 1 from public.shift_cancellations cancellation where cancellation.shift_id = shift->>'id'
          and (cancellation.reactivated_at is null or cancellation.reactivated_at < cancellation.cancelled_at))
      group by entry.service_date
    ) days),'[]'::jsonb));
end;
$$;

drop function public.restore_availability(uuid,date[],date[]);
create function public.restore_availability(target_member_id uuid,service_dates date[],unavailable_dates date[],confirmed_dates date[]) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare service_date date;
begin
  if coalesce(cardinality(service_dates),0) not between 1 and 1000 or unavailable_dates is null or confirmed_dates is null
    or not unavailable_dates <@ service_dates or not confirmed_dates <@ service_dates or unavailable_dates && confirmed_dates then
    raise exception 'Diensttage ungueltig.' using errcode = '22023';
  end if;
  foreach service_date in array service_dates loop
    if service_date = any(unavailable_dates) then
      perform public.set_availability(target_member_id,array[service_date],false);
    elsif service_date = any(confirmed_dates) then
      perform public.set_availability(target_member_id,array[service_date],true);
    else
      perform public.set_availability(target_member_id,array[service_date],true);
      delete from public.availability_confirmations where member_id = target_member_id and date = service_date;
    end if;
  end loop;
end;
$$;

create or replace function bsv_private.snapshot(actor public.members) returns jsonb
language sql stable set search_path = pg_catalog as $$
  select bsv_private.snapshot_before_availability(actor) || jsonb_build_object(
    'availabilityExceptions',coalesce((select jsonb_agg(jsonb_build_object('memberId',member_id,'date',date)) from public.availability_exceptions),'[]'::jsonb),
    'availabilityConfirmations',coalesce((select jsonb_agg(jsonb_build_object('memberId',member_id,'date',date)) from public.availability_confirmations),'[]'::jsonb),
    'activatedMemberIds',coalesce((select jsonb_agg(id) from public.members where account_status = 'aktiv' and archived_at is null),'[]'::jsonb));
$$;

create or replace function public.mutate_schedule(expected_version bigint, command jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare actor public.members; service_date date; target_member_id uuid; target_qualifications text[];
begin
  perform 1 from public.schedule_state where id = 1 for update;
  actor := bsv_private.actor();
  if command->>'type' in ('assign','signup') then
    target_member_id := case when command->>'type' = 'signup' then actor.id else nullif(command->>'memberId','')::uuid end;
    if target_member_id is not null then
      select qualifications into target_qualifications from public.members where id = target_member_id;
    end if;
    if target_qualifications = array['Betriebswart']::text[] then
      raise exception 'Mitglieder mit ausschliesslicher Betriebswart-Qualifikation koennen nicht eingeplant werden.' using errcode = '22023';
    end if;
  end if;
  if command->>'type' = 'assign' and command->>'memberId' is not null then
    select (shift->>'date')::date into service_date from public.schedule_state state
      cross join lateral jsonb_array_elements(state.data) entry(shift)
      where exists(select 1 from jsonb_array_elements(shift->'tasks') task where task->>'id' = command->>'taskId');
    if exists(select 1 from public.availability_exceptions where member_id = (command->>'memberId')::uuid and date = service_date)
      and command->'availabilityConfirmed' is distinct from 'true'::jsonb then
      raise exception 'Mitglied ist nicht verfuegbar. Bitte neu laden und die Zuweisung ausdruecklich bestaetigen.' using errcode = '22023';
    end if;
  end if;
  return public.mutate_schedule_before_availability(expected_version,command - 'availabilityConfirmed');
end;
$$;

revoke all on function public.load_availability(),public.set_availability(uuid,date[],boolean),public.restore_availability(uuid,date[],date[],date[]) from public,anon;
grant execute on function public.load_availability(),public.set_availability(uuid,date[],boolean),public.restore_availability(uuid,date[],date[],date[]) to authenticated;
revoke all on function bsv_private.snapshot(public.members) from public,anon,authenticated;

commit;