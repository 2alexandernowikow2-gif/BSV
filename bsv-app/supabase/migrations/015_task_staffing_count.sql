begin;

create function public.set_task_count(expected_version bigint, task_id text, target_count integer)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare actor public.members; state public.schedule_state; shift jsonb; target_task_value jsonb;
  replacement jsonb; prefix_tasks jsonb; grouped_tasks jsonb; suffix_tasks jsonb;
  target_shift integer; slot_count integer; assigned_count integer; slot_index integer; first_group_position integer;
begin
  select * into state from public.schedule_state where id = 1 for update;
  actor := bsv_private.actor();
  if actor.role <> 'admin' then raise exception 'Administrator required' using errcode = '42501'; end if;
  if expected_version is null or expected_version <> state.version then
    raise exception 'Schedule version conflict' using errcode = '40001';
  end if;
  if task_id is null or task_id !~ '^[A-Za-z0-9_-]{1,100}$' or target_count is null or target_count not between 1 and 20 then
    raise exception 'Invalid task count' using errcode = '22023';
  end if;

  select entry.value, (entry.ordinality - 1)::integer into shift, target_shift
    from jsonb_array_elements(state.data) with ordinality as entry(value, ordinality)
    where exists (select 1 from jsonb_array_elements(entry.value->'tasks') task where task->>'id' = set_task_count.task_id);
  if target_shift is null then raise exception 'Task not found' using errcode = '22023'; end if;
  select value into target_task_value from jsonb_array_elements(shift->'tasks') as entry(value)
    where value->>'id' = set_task_count.task_id;

  if bsv_private.local_instant(shift->>'date',shift->>'start') <= statement_timestamp() then
    raise exception 'Past or started shifts are read-only' using errcode = '22023';
  end if;
  if exists(select 1 from public.planning_periods where month = date_trunc('month',(shift->>'date')::date)::date and status = 'closed') then
    raise exception 'Planning period is closed' using errcode = '55000';
  end if;
  if exists(select 1 from public.shift_cancellations cancellation where cancellation.shift_id = shift->>'id'
    and (cancellation.reactivated_at is null or cancellation.reactivated_at < cancellation.cancelled_at)) then
    raise exception 'Cancelled shifts must be reactivated first' using errcode = '55000';
  end if;

  select count(*)::integer, count(*) filter (where value->'memberId' <> 'null'::jsonb)::integer
    into slot_count, assigned_count
    from jsonb_array_elements(shift->'tasks') as entry(value)
    where value - 'id' - 'memberId' = target_task_value - 'id' - 'memberId';
  if target_count < assigned_count then raise exception 'Assigned staff slots cannot be removed' using errcode = '22023'; end if;

  select min(ordinality)::integer into first_group_position
    from jsonb_array_elements(shift->'tasks') with ordinality as entry(value, ordinality)
    where value - 'id' - 'memberId' = target_task_value - 'id' - 'memberId';

  with ranked_tasks as (
    select value, ordinality,
      (value - 'id' - 'memberId' = target_task_value - 'id' - 'memberId') as same_group,
      row_number() over (partition by value - 'id' - 'memberId'
        order by (value->'memberId' <> 'null'::jsonb) desc, ordinality) as group_position
    from jsonb_array_elements(shift->'tasks') with ordinality as entry(value, ordinality)
  )
  select
    coalesce(jsonb_agg(value order by ordinality) filter (where not same_group and ordinality < first_group_position),'[]'::jsonb),
    coalesce(jsonb_agg(value order by ordinality) filter (where same_group and group_position <= target_count),'[]'::jsonb),
    coalesce(jsonb_agg(value order by ordinality) filter (where not same_group and ordinality > first_group_position),'[]'::jsonb)
    into prefix_tasks, grouped_tasks, suffix_tasks
    from ranked_tasks;

  if target_count > slot_count then
    for slot_index in slot_count + 1..target_count loop
      grouped_tasks := grouped_tasks || jsonb_build_array(
        jsonb_set(jsonb_set(target_task_value,'{id}',to_jsonb(gen_random_uuid()::text),false),'{memberId}','null'::jsonb,false));
    end loop;
  end if;

  replacement := prefix_tasks || grouped_tasks || suffix_tasks;
  state.data := jsonb_set(state.data,array[target_shift::text,'tasks'],replacement,false);
  perform bsv_private.validate_state(state.data);
  update public.schedule_state set data = state.data, version = state.version + 1 where id = 1;
  return bsv_private.snapshot(actor);
end;
$$;

revoke all on function public.set_task_count(bigint,text,integer) from public, anon, service_role;
grant execute on function public.set_task_count(bigint,text,integer) to authenticated;

commit;