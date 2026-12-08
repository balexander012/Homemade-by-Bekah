-- Raw images stay in baking-photos. Only the current, explicitly approved derivative
-- snapshot is readable through the publishing application.
create schema baking_photo_publication;
revoke all on schema baking_photo_publication from public, anon, authenticated;
grant usage on schema baking_photo_publication to service_role;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values ('baking-product-delivery','baking-product-delivery',false,2097152,array['image/webp']);

create table baking_photo_publication.sources (
  workspace uuid not null references public.workspaces,
  id uuid not null,
  recipe_photo_id uuid,
  path text not null,
  render_path text not null,
  thumb_path text not null,
  filename text not null,
  caption text not null,
  width int not null check(width between 1 and 20000),
  height int not null check(height between 1 and 20000),
  created_at timestamptz not null default now(),
  primary key(workspace,id),
  unique(workspace,recipe_photo_id),
  check(path like workspace::text || '/%' and render_path like workspace::text || '/%' and thumb_path like workspace::text || '/%')
);

create table baking_photo_publication.galleries (
  workspace uuid not null references public.workspaces,
  product_id text not null check(product_id ~ '^[a-z0-9][a-z0-9_-]{0,99}$'),
  revision int not null default 0 check(revision >= 0),
  draft jsonb not null default '[]',
  live_revision uuid,
  verified_at timestamptz,
  primary key(workspace,product_id),
  check(jsonb_typeof(draft)='array' and jsonb_array_length(draft)<=8)
);

create table baking_photo_publication.publications (
  workspace uuid not null,
  product_id text not null,
  id uuid not null,
  draft jsonb not null,
  published_by uuid not null,
  published_at timestamptz not null default now(),
  primary key(workspace,product_id,id),
  unique(workspace,id),
  foreign key(workspace,product_id) references baking_photo_publication.galleries(workspace,product_id),
  check(jsonb_typeof(draft)='array' and jsonb_array_length(draft)<=8)
);

alter table baking_photo_publication.galleries add constraint gallery_has_publication
  foreign key(workspace,product_id,live_revision) references baking_photo_publication.publications(workspace,product_id,id);

alter table baking_photo_publication.sources enable row level security;
alter table baking_photo_publication.galleries enable row level security;
alter table baking_photo_publication.publications enable row level security;
revoke all on all tables in schema baking_photo_publication from public, anon, authenticated;
grant select,insert on baking_photo_publication.sources,baking_photo_publication.publications to service_role;
grant select,insert,update on baking_photo_publication.galleries to service_role;
grant select on public.recipe_photos to service_role;

create function public.bakery_photo_register(p_workspace uuid, p_actor uuid, p_input jsonb)
returns uuid language plpgsql set search_path='' as $$
declare
  photo uuid := (p_input->>'id')::uuid;
  recipe_photo uuid := (p_input->>'recipePhotoId')::uuid;
  stem text := p_workspace::text || '/product-photos/' || photo::text || '/';
  matched uuid;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Kitchen access is required' using errcode='42501'; end if;
  if recipe_photo is null then
    insert into baking_photo_publication.sources(workspace,id,path,render_path,thumb_path,filename,caption,width,height)
    values(p_workspace,photo,stem||'original',stem||'render',stem||'thumb',p_input->>'filename',p_input->>'caption',
      (p_input->>'width')::int,(p_input->>'height')::int) on conflict do nothing;
    select id into matched from baking_photo_publication.sources where workspace=p_workspace and id=photo and recipe_photo_id is null;
  else
    insert into baking_photo_publication.sources(workspace,id,recipe_photo_id,path,render_path,thumb_path,filename,caption,width,height)
    select p_workspace,photo,r.id,r.path,r.path,r.thumb_path,r.original_filename,r.caption,r.width,r.height
      from public.recipe_photos r where r.workspace_id=p_workspace and r.id=recipe_photo and r.state='stored'
    on conflict do nothing;
    select id into matched from baking_photo_publication.sources where workspace=p_workspace and recipe_photo_id=recipe_photo;
  end if;
  if matched is null then raise exception 'The original photo is not available' using errcode='23514'; end if;
  return matched;
end;
$$;

create function public.bakery_photo_snapshot(p_workspace uuid, p_actor uuid)
returns jsonb language plpgsql stable set search_path='' as $$
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Kitchen access is required' using errcode='42501'; end if;
  return jsonb_build_object(
    'photos', coalesce((select jsonb_agg(jsonb_build_object(
      'id',s.id,'path',s.path,'thumbPath',s.thumb_path,'caption',s.caption,'width',s.width,'height',s.height,
      'recipePhotoId',s.recipe_photo_id,'createdAt',s.created_at) order by s.created_at desc,s.id)
      from baking_photo_publication.sources s where s.workspace=p_workspace),'[]'),
    'galleries', coalesce((select jsonb_agg(jsonb_build_object(
      'productId',g.product_id,'revision',g.revision,'draft',g.draft,'live',coalesce(p.draft,'[]'),
      'liveRevision',g.live_revision,'publishedAt',p.published_at,'verifiedAt',g.verified_at,
      'history',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'publishedAt',h.published_at) order by h.published_at desc,h.id)
        from (select q.id,q.published_at from baking_photo_publication.publications q
              where q.workspace=g.workspace and q.product_id=g.product_id
              order by q.published_at desc,q.id limit 40) h),'[]')) order by g.product_id)
      from baking_photo_publication.galleries g
      left join baking_photo_publication.publications p on p.workspace=g.workspace and p.product_id=g.product_id and p.id=g.live_revision
      where g.workspace=p_workspace),'[]'));
end;
$$;

create function public.bakery_photo_save(p_workspace uuid,p_actor uuid,p_product text,p_revision int,p_entries jsonb)
returns void language plpgsql set search_path='' as $$
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Kitchen access is required' using errcode='42501'; end if;
  if p_entries is null or jsonb_typeof(p_entries)<>'array' or jsonb_array_length(p_entries)>8 then
    raise exception 'Choose up to eight photos' using errcode='23514';
  end if;
  if jsonb_array_length(p_entries)<>(select count(distinct n->>'photoId') from jsonb_array_elements(p_entries) n)
    or exists(select 1 from jsonb_array_elements(p_entries) n
      where not exists(select 1 from baking_photo_publication.sources s where s.workspace=p_workspace and s.id::text=n->>'photoId'))
    then raise exception 'Choose distinct photos from this kitchen' using errcode='23514'; end if;
  insert into baking_photo_publication.galleries(workspace,product_id) values(p_workspace,p_product) on conflict do nothing;
  update baking_photo_publication.galleries set draft=p_entries,revision=revision+1
    where workspace=p_workspace and product_id=p_product and revision=p_revision;
  if not found then raise exception 'Reload the gallery before saving' using errcode='40001'; end if;
end;
$$;

create function public.bakery_photo_prepare(p_workspace uuid,p_actor uuid,p_product text,p_revision int,p_restore uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  draft_entries jsonb;
  photos jsonb;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Kitchen access is required' using errcode='42501'; end if;
  select g.draft into draft_entries from baking_photo_publication.galleries g
    where g.workspace=p_workspace and g.product_id=p_product and g.revision=p_revision;
  if not found then raise exception 'Reload the gallery before publishing' using errcode='40001'; end if;
  if p_restore is not null then
    select p.draft into draft_entries from baking_photo_publication.publications p
      where p.workspace=p_workspace and p.product_id=p_product and p.id=p_restore;
    if not found then raise exception 'This publication is unavailable' using errcode='23514'; end if;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'renderPath',s.render_path)), '[]') into photos
    from baking_photo_publication.sources s where s.workspace=p_workspace
      and exists(select 1 from jsonb_array_elements(draft_entries) n where n->>'photoId'=s.id::text);
  return jsonb_build_object('entries',draft_entries,'sources',photos);
end;
$$;

create function public.bakery_photo_commit(p_workspace uuid,p_actor uuid,p_product text,p_revision int,p_release uuid,p_restore uuid)
returns void language plpgsql set search_path='' as $$
declare
  gallery baking_photo_publication.galleries%rowtype;
  draft_entries jsonb;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Kitchen access is required' using errcode='42501'; end if;
  select * into gallery from baking_photo_publication.galleries
    where workspace=p_workspace and product_id=p_product for update;
  if not found or gallery.revision<>p_revision
    then raise exception 'Reload the gallery before publishing' using errcode='40001'; end if;
  draft_entries:=gallery.draft;
  if p_restore is not null then
    select p.draft into draft_entries from baking_photo_publication.publications p
      where p.workspace=p_workspace and p.product_id=p_product and p.id=p_restore;
    if not found then raise exception 'This publication is unavailable' using errcode='23514'; end if;
  end if;
  insert into baking_photo_publication.publications(workspace,product_id,id,draft,published_by)
    values(p_workspace,p_product,p_release,draft_entries,p_actor);
  update baking_photo_publication.galleries set live_revision=p_release, verified_at=null, revision=revision+1
    where workspace=p_workspace and product_id=p_product;
end;
$$;

create function public.bakery_photo_verify(p_workspace uuid,p_actor uuid,p_product text,p_release uuid)
returns void language plpgsql set search_path='' as $$
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Kitchen access is required' using errcode='42501'; end if;
  update baking_photo_publication.galleries set verified_at=coalesce(verified_at,now())
    where workspace=p_workspace and product_id=p_product and live_revision=p_release;
end;
$$;

create function public.bakery_photo_public_feed(p_workspace uuid,p_product text)
returns jsonb language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'productId',p.product_id,'revision',p.id,'publishedAt',p.published_at,
    'photos',coalesce((select jsonb_agg(jsonb_build_object(
       'id',e.entry->>'photoId','alt',e.entry->>'alt','position',e.position,'primary',e.position=1) order by e.position)
       from jsonb_array_elements(p.draft) with ordinality e(entry,position)),'[]')) order by p.product_id),'[]')
  from baking_photo_publication.galleries g
  join baking_photo_publication.publications p on p.workspace=g.workspace and p.product_id=g.product_id and p.id=g.live_revision
  where g.workspace=p_workspace and (p_product is null or g.product_id=p_product);
$$;

create function public.bakery_photo_is_deliverable(p_workspace uuid,p_product text,p_release uuid,p_photo uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from baking_photo_publication.galleries g
    join baking_photo_publication.publications p on p.workspace=g.workspace and p.product_id=g.product_id and p.id=g.live_revision
    where g.workspace=p_workspace and g.product_id=p_product and g.live_revision=p_release
      and exists(select 1 from jsonb_array_elements(p.draft) e where e->>'photoId'=p_photo::text));
$$;

revoke execute on function public.bakery_photo_register(uuid,uuid,jsonb),public.bakery_photo_snapshot(uuid,uuid),
  public.bakery_photo_save(uuid,uuid,text,int,jsonb),public.bakery_photo_prepare(uuid,uuid,text,int,uuid),
  public.bakery_photo_commit(uuid,uuid,text,int,uuid,uuid),public.bakery_photo_verify(uuid,uuid,text,uuid),
  public.bakery_photo_public_feed(uuid,text),public.bakery_photo_is_deliverable(uuid,text,uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.bakery_photo_register(uuid,uuid,jsonb),public.bakery_photo_snapshot(uuid,uuid),
  public.bakery_photo_save(uuid,uuid,text,int,jsonb),public.bakery_photo_prepare(uuid,uuid,text,int,uuid),
  public.bakery_photo_commit(uuid,uuid,text,int,uuid,uuid),public.bakery_photo_verify(uuid,uuid,text,uuid),
  public.bakery_photo_public_feed(uuid,text),public.bakery_photo_is_deliverable(uuid,text,uuid,uuid)
  to service_role;
