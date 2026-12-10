create function public.bakery_subscriber_overview(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'email', (select count(*) from bakery.marketing_contacts where workspace=p_workspace and status='confirmed'),
    'sms', (select count(*) from bakery.sms_contacts where workspace=p_workspace and status='confirmed')
  );
$$;

revoke all on function public.bakery_subscriber_overview(uuid) from public,anon,authenticated;
grant execute on function public.bakery_subscriber_overview(uuid) to service_role;
