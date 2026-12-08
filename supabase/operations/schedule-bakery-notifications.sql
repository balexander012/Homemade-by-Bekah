-- Run separately from the Square schedule, after testing the notification providers.
-- Store a dedicated bearer in Vault, separate from the Square scheduler token.
begin;

do $verify_notification_schedule$
declare
  project_url text;
  notification_token text;
begin
  select decrypted_secret into strict project_url
  from vault.decrypted_secrets where name = 'bakery_automation_project_url';
  select decrypted_secret into strict notification_token
  from vault.decrypted_secrets where name = 'bakery_automation_notification_token';
  if project_url not in ('https://dhmlvkplcfnvqbelovjb.supabase.co', 'https://zzvcpamwsoyfcimrevgf.supabase.co')
     or notification_token !~ '^[a-zA-Z0-9_-]{32,128}$' then
    raise exception 'Verify the bakery automation URL and notification token in Vault.';
  end if;
end $verify_notification_schedule$;

select cron.schedule(
  'bakery-notifications',
  '*/5 * * * *',
  $job$
  select net.http_post(
    url := project.decrypted_secret || '/functions/v1/bakery-automation/notifications',
    headers := jsonb_build_object('Authorization', 'Bearer ' || token.decrypted_secret),
    timeout_milliseconds := 50000
  )
  from vault.decrypted_secrets project
  cross join vault.decrypted_secrets token
  where project.name = 'bakery_automation_project_url'
    and token.name = 'bakery_automation_notification_token'
    and project.decrypted_secret in ('https://dhmlvkplcfnvqbelovjb.supabase.co', 'https://zzvcpamwsoyfcimrevgf.supabase.co')
  $job$
);

commit;
