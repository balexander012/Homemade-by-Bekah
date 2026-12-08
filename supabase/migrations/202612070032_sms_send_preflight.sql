-- Recheck consent and window eligibility immediately before sending.
-- Only a confirmed pre-submission failure returns an SMS job to the queue.
create function public.bakery_prepare_window_sms(p_workspace uuid,p_id uuid,p_lease uuid,p_retry boolean)
returns boolean language plpgsql set search_path = '' as $$
declare job bakery.sms_jobs;
begin
  select * into job from bakery.sms_jobs where workspace=p_workspace and id=p_id and lease=p_lease
    and status='sending' and provider_sid is null for update;
  if not found or job.lease_until<=clock_timestamp() then return false; end if;

  if not exists(select 1 from bakery.sms_contacts c where c.workspace=p_workspace and c.phone=job.phone and c.status='confirmed')
    or not exists(select 1 from bakery.windows w where w.workspace=p_workspace and w.id=job.window_id
      and w.revision=job.window_revision and w.state='open' and w.opens_at<=clock_timestamp() and w.closes_at>clock_timestamp())
  then
    update bakery.sms_jobs set status='canceled',lease=null,lease_until=null where id=p_id and workspace=p_workspace;
    return false;
  end if;

  if p_retry then
    update bakery.sms_jobs set status='pending',lease=null,lease_until=null,
      send_after=greatest(send_after,clock_timestamp()+interval '5 minutes')
      where id=p_id and workspace=p_workspace;
    return false;
  end if;
  return true;
end;
$$;

revoke all on function public.bakery_prepare_window_sms(uuid,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.bakery_prepare_window_sms(uuid,uuid,uuid,boolean) to service_role;
