-- Run on the verified project after the functions have accepted a manual test.
-- Store the exact project origin and scoped bearer token in Vault before scheduling.
-- Do not place the project service-role key in the scheduler.
begin;

do $verify_bakery_schedule$
declare
  project_url text;
  automation_token text;
begin
  select decrypted_secret into strict project_url
  from vault.decrypted_secrets where name = 'bakery_automation_project_url';
  select decrypted_secret into strict automation_token
  from vault.decrypted_secrets where name = 'bakery_automation_token';
  if project_url not in ('https://dhmlvkplcfnvqbelovjb.supabase.co', 'https://zzvcpamwsoyfcimrevgf.supabase.co')
     or automation_token !~ '^[a-zA-Z0-9_-]{32,128}$' then
    raise exception 'Verify the bakery automation URL and token in Vault.';
  end if;
end $verify_bakery_schedule$;

select cron.schedule(
  'bakery-square-reconciliation',
  '*/5 * * * *',
  $job$
  select net.http_post(
    url := project.decrypted_secret || '/functions/v1/bakery-automation/reconcile',
    headers := jsonb_build_object('Authorization', 'Bearer ' || token.decrypted_secret),
    timeout_milliseconds := 50000
  )
  from vault.decrypted_secrets project
  cross join vault.decrypted_secrets token
  where project.name = 'bakery_automation_project_url'
    and token.name = 'bakery_automation_token'
    and project.decrypted_secret in ('https://dhmlvkplcfnvqbelovjb.supabase.co', 'https://zzvcpamwsoyfcimrevgf.supabase.co')
  $job$
);

commit;
