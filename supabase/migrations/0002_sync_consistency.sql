-- Additive columns and an atomic quota adjustment.
-- Safe to re-run. Apply in the Supabase SQL editor before deploying the
-- backend build that writes genre / source_type / metadata_status.
-- Existing uploads keep working if this migration has not been applied yet:
-- the backend omits the new columns until `user_tracks.genre` is selectable.

alter table public.user_tracks add column if not exists genre text;
alter table public.user_tracks add column if not exists source_type text not null default 'upload';
alter table public.user_tracks add column if not exists metadata_status text not null default 'ready';

-- Service role only. Security definer so the update is one statement.
create or replace function public.adjust_storage_quota(p_user_id text, p_delta bigint, p_now bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.storage_quotas
  set used_bytes = greatest(0, used_bytes + p_delta),
      updated_at = p_now
  where user_id = p_user_id;
end;
$$;

revoke all on function public.adjust_storage_quota(text, bigint, bigint) from public;
revoke all on function public.adjust_storage_quota(text, bigint, bigint) from anon;
revoke all on function public.adjust_storage_quota(text, bigint, bigint) from authenticated;
grant execute on function public.adjust_storage_quota(text, bigint, bigint) to service_role;
