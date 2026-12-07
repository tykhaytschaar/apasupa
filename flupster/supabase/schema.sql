-- Flupster: közös dalkészlet, a felhasználók listái és a közös tagek.
-- Futtatás: Supabase Dashboard → SQL Editor → beillesztés → Run. Újrafuttatható.
--
-- Hozzáférés: a böngésző nem éri el közvetlenül az adatbázist, csak a Netlify Functions
-- (flupster/lib/db/supabase.mjs). A függvények a bejelentkezett felhasználó tokenjével
-- kérdeznek, így az alábbi RLS-szabályok a szerveroldali ellenőrzés mögött második
-- védelmi vonalként is érvényesek. Minden lista nyilvános (az app belépés nélkül tölti le).

-- ---- Profil ---------------------------------------------------------------------------
-- A fiók az auth.users sora (e-mail + kód, jelszó nincs). A becenév nem kötelező, ha van,
-- egyedi (kis/nagybetű nem számít), és a listák készítőjeként látszik az appban.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  nickname text check (
    nickname is null
    or (char_length(nickname) between 2 and 30 and nickname = btrim(nickname))
  ),
  created_at timestamptz not null default now()
);
create unique index if not exists profiles_nickname_key on public.profiles (lower(nickname));

-- ---- Dalok ----------------------------------------------------------------------------
-- Közös dalkészlet: egy Spotify-dal a rendszerben egyszer szerepel, bárki listájára
-- felkerülhet. Az owner_id a feltöltő: csak ő szerkesztheti a dal adatait (cím, előadó, év),
-- és csak ő törölheti, ha más listáján nincs rajta. Tagelni bárki tagelheti.
-- Az URL kanonikus alakja https://open.spotify.com/track/<spotify_id>.
create table if not exists public.songs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  spotify_id text not null check (spotify_id ~ '^[A-Za-z0-9]{22}$'),
  title text not null check (char_length(title) between 1 and 300),
  artist text not null check (char_length(artist) between 1 and 300),
  release_year integer not null check (release_year between 1000 and 2100),
  -- Honnan van az évszám: kézi megadás, vagy elfogadott MusicBrainz/Discogs javaslat.
  year_source text not null default 'manual'
    check (year_source in ('manual', 'musicbrainz', 'discogs')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (spotify_id)
);

-- ---- Közös tagek ------------------------------------------------------------------------
-- Egy közös szókincs (pl. genre). Bármely bejelentkezett felhasználó felvehet újat; a
-- hasonló nevű tagre a feltöltő felület rákérdez. Átnevezni és törölni csak az adatbázisban lehet.
create table if not exists public.tags (
  id bigint generated always as identity primary key,
  name text not null check (char_length(name) between 1 and 30 and name = lower(btrim(name))),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists tags_name_key on public.tags (name);

create table if not exists public.song_tags (
  song_id uuid not null references public.songs (id) on delete cascade,
  tag_id bigint not null references public.tags (id) on delete cascade,
  primary key (song_id, tag_id)
);
create index if not exists song_tags_tag_idx on public.song_tags (tag_id);

-- ---- Listák -----------------------------------------------------------------------------
-- A slug az app letöltési címe (/api/lists/<slug>): létrehozáskor jön a névből, utána nem
-- változik (átnevezéskor sem), mert az app a forrás URL alapján ismeri fel a listát.
-- Az updated_at a lista verziója (az API-ban uploadedAt): minden olyan változás emeli, ami
-- a letöltött JSON-t érinti (név, dalok és sorrendjük, a dalok adatai és tagjei).
create table if not exists public.lists (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  slug text not null check (char_length(slug) <= 60 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null check (char_length(name) between 1 and 80 and name = btrim(name)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists lists_slug_key on public.lists (slug);
create index if not exists lists_owner_idx on public.lists (owner_id);

create table if not exists public.list_songs (
  list_id uuid not null references public.lists (id) on delete cascade,
  song_id uuid not null references public.songs (id) on delete cascade,
  position integer not null,
  primary key (list_id, song_id)
);
create index if not exists list_songs_song_idx on public.list_songs (song_id);

-- Átállás a felhasználónkénti egyediségről (unique (owner_id, spotify_id)) a közös
-- dalkészletre: az ismétlődő dalokból a legkorábban feltöltött marad, a többi listái és
-- tagjei átkerülnek rá, utána törlődnek. Ha a régi megkötés már nincs meg, nem csinál semmit.
do $$
declare r record;
begin
  if exists (select 1 from pg_constraint where conname = 'songs_owner_id_spotify_id_key') then
    for r in
      select s.id as dup, k.id as keep
      from public.songs s
      cross join lateral (
        select x.id from public.songs x where x.spotify_id = s.spotify_id
        order by x.created_at, x.id limit 1
      ) k
      where k.id <> s.id
    loop
      insert into public.list_songs (list_id, song_id, position)
        select ls.list_id, r.keep, ls.position from public.list_songs ls where ls.song_id = r.dup
        on conflict (list_id, song_id) do nothing;
      insert into public.song_tags (song_id, tag_id)
        select r.keep, st.tag_id from public.song_tags st where st.song_id = r.dup
        on conflict do nothing;
      delete from public.songs where id = r.dup;
    end loop;
    alter table public.songs drop constraint songs_owner_id_spotify_id_key;
  end if;
end $$;
create unique index if not exists songs_spotify_id_key on public.songs (spotify_id);

-- ---- Verzió (updated_at) ----------------------------------------------------------------

create or replace function public.songs_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists songs_before_update on public.songs;
create trigger songs_before_update before update on public.songs
  for each row execute function public.songs_before_update();

-- A lista nevének változása új verzió; az updated_at közvetlen írása (pl. migráció) megmarad.
create or replace function public.lists_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.name is distinct from old.name then
    new.updated_at := now();
  end if;
  return new;
end $$;

drop trigger if exists lists_before_update on public.lists;
create trigger lists_before_update before update on public.lists
  for each row execute function public.lists_before_update();

-- Dal adatainak változása: minden lista, amin rajta van, új verziót kap, a más felhasználóké
-- is (ezért security definer: a lists táblát az RLS csak a saját sorokra engedné írni).
create or replace function public.songs_touch_lists() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.lists l set updated_at = now()
  where l.id in (
    select ls.list_id from public.list_songs ls
    join new_rows n on n.id = ls.song_id
    join old_rows o on o.id = n.id
    where (n.title, n.artist, n.release_year) is distinct from (o.title, o.artist, o.release_year)
  );
  return null;
end $$;

drop trigger if exists songs_touch_lists on public.songs;
create trigger songs_touch_lists after update on public.songs
  referencing new table as new_rows old table as old_rows
  for each statement execute function public.songs_touch_lists();

-- Tag fel/le egy dalon: a dal listái új verziót kapnak (a lista JSON-ja a tageket is
-- tartalmazza), a más felhasználóké is (security definer, mint fent).
create or replace function public.song_tags_touch_lists() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.lists l set updated_at = now()
  where l.id in (
    select ls.list_id from public.list_songs ls join changed c on c.song_id = ls.song_id
  );
  return null;
end $$;

drop trigger if exists song_tags_touch_lists_ins on public.song_tags;
create trigger song_tags_touch_lists_ins after insert on public.song_tags
  referencing new table as changed
  for each statement execute function public.song_tags_touch_lists();
drop trigger if exists song_tags_touch_lists_del on public.song_tags;
create trigger song_tags_touch_lists_del after delete on public.song_tags
  referencing old table as changed
  for each statement execute function public.song_tags_touch_lists();

-- Dal fel/le egy listán (dal törlésekor is, a kaszkád miatt).
create or replace function public.list_songs_touch_lists() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.lists l set updated_at = now()
  where l.id in (select c.list_id from changed c);
  return null;
end $$;

drop trigger if exists list_songs_touch_lists_ins on public.list_songs;
create trigger list_songs_touch_lists_ins after insert on public.list_songs
  referencing new table as changed
  for each statement execute function public.list_songs_touch_lists();
drop trigger if exists list_songs_touch_lists_del on public.list_songs;
create trigger list_songs_touch_lists_del after delete on public.list_songs
  referencing old table as changed
  for each statement execute function public.list_songs_touch_lists();

-- ---- Jogosultság ------------------------------------------------------------------------
-- Olvasni mindent lehet (a listák nyilvánosak, a tagek közösek); írni csak a sajátot.
-- `(select auth.uid())`: a tervező egyszer értékeli ki, nem soronként.

alter table public.profiles enable row level security;
alter table public.songs enable row level security;
alter table public.tags enable row level security;
alter table public.song_tags enable row level security;
alter table public.lists enable row level security;
alter table public.list_songs enable row level security;

grant select on public.profiles, public.songs, public.tags, public.song_tags,
  public.lists, public.list_songs to anon, authenticated;
grant insert, update on public.profiles to authenticated;
grant insert, update, delete on public.songs, public.song_tags, public.lists,
  public.list_songs to authenticated;
grant insert on public.tags to authenticated;
-- A titkos kulcs (service_role) megkerüli az RLS-t, de táblajog nélkül ő sem fér hozzá:
-- az újabb Supabase-projektek nem adnak alapértelmezett jogot az új táblákra. Csak a
-- helyi admin-szkriptek (pl. a migráció) használják; a szerver a publishable kulccsal fut.
grant select, insert, update, delete on public.profiles, public.songs, public.tags,
  public.song_tags, public.lists, public.list_songs to service_role;

drop policy if exists "public read" on public.profiles;
create policy "public read" on public.profiles for select to anon, authenticated using (true);
drop policy if exists "own profile insert" on public.profiles;
create policy "own profile insert" on public.profiles for insert to authenticated
  with check (id = (select auth.uid()));
drop policy if exists "own profile update" on public.profiles;
create policy "own profile update" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy if exists "public read" on public.songs;
create policy "public read" on public.songs for select to anon, authenticated using (true);
drop policy if exists "own songs insert" on public.songs;
create policy "own songs insert" on public.songs for insert to authenticated
  with check (owner_id = (select auth.uid()));
drop policy if exists "own songs update" on public.songs;
create policy "own songs update" on public.songs for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
-- Törölni a feltöltő törölheti, és csak ha más felhasználó listáján nincs rajta.
drop policy if exists "own songs delete" on public.songs;
create policy "own songs delete" on public.songs for delete to authenticated
  using (
    owner_id = (select auth.uid())
    and not exists (
      select 1 from public.list_songs ls join public.lists l on l.id = ls.list_id
      where ls.song_id = songs.id and l.owner_id <> (select auth.uid())
    )
  );

drop policy if exists "public read" on public.tags;
create policy "public read" on public.tags for select to anon, authenticated using (true);
drop policy if exists "tags insert" on public.tags;
create policy "tags insert" on public.tags for insert to authenticated
  with check (created_by = (select auth.uid()));

drop policy if exists "public read" on public.song_tags;
create policy "public read" on public.song_tags for select to anon, authenticated using (true);
-- Tagelni bármely dalt bárki tagelheti (a tagek közösek).
drop policy if exists "own song tags insert" on public.song_tags;
drop policy if exists "song tags insert" on public.song_tags;
create policy "song tags insert" on public.song_tags for insert to authenticated with check (true);
drop policy if exists "own song tags delete" on public.song_tags;
drop policy if exists "song tags delete" on public.song_tags;
create policy "song tags delete" on public.song_tags for delete to authenticated using (true);

drop policy if exists "public read" on public.lists;
create policy "public read" on public.lists for select to anon, authenticated using (true);
drop policy if exists "own lists insert" on public.lists;
create policy "own lists insert" on public.lists for insert to authenticated
  with check (owner_id = (select auth.uid()));
drop policy if exists "own lists update" on public.lists;
create policy "own lists update" on public.lists for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
drop policy if exists "own lists delete" on public.lists;
create policy "own lists delete" on public.lists for delete to authenticated
  using (owner_id = (select auth.uid()));

-- Saját listára bármely dal (a közös készletből) felkerülhet.
drop policy if exists "public read" on public.list_songs;
create policy "public read" on public.list_songs for select to anon, authenticated using (true);
drop policy if exists "own list songs insert" on public.list_songs;
create policy "own list songs insert" on public.list_songs for insert to authenticated
  with check (
    exists (select 1 from public.lists l where l.id = list_id and l.owner_id = (select auth.uid()))
  );
drop policy if exists "own list songs delete" on public.list_songs;
create policy "own list songs delete" on public.list_songs for delete to authenticated
  using (exists (
    select 1 from public.lists l where l.id = list_id and l.owner_id = (select auth.uid())
  ));

-- ---- Függvények ---------------------------------------------------------------------------

-- Egy lista dalainak cseréje egy tranzakcióban (sorrend = a tömb sorrendje). A hívó
-- jogosultságával fut, így az RLS itt is érvényes.
create or replace function public.set_list_songs(p_list uuid, p_songs uuid[]) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (
    select 1 from public.lists where id = p_list and owner_id = (select auth.uid())
  ) then
    raise exception 'nincs ilyen lista' using errcode = 'P0002';
  end if;
  delete from public.list_songs where list_id = p_list;
  insert into public.list_songs (list_id, song_id, position)
    select p_list, t.sid, t.ord
    from unnest(p_songs) with ordinality as t(sid, ord);
  -- Üres listánál a triggerek nem futnak le (nincs érintett sor), ezért itt is emeljük.
  update public.lists set updated_at = now() where id = p_list;
end $$;

grant execute on function public.set_list_songs(uuid, uuid[]) to authenticated;

-- A nyilvános katalógus (GET /api/lists): a nem üres listák készítővel, dalszámmal és a
-- dalaik leggyakoribb (legfeljebb 8) tagjével, a legutóbb változott elöl.
create or replace function public.catalog() returns table (
  slug text, name text, owner text, song_count integer, tags text[],
  created_at timestamptz, updated_at timestamptz
)
language sql stable security invoker set search_path = '' as $$
  select l.slug, l.name, p.nickname,
    (select count(*)::integer from public.list_songs ls where ls.list_id = l.id),
    coalesce((
      select array_agg(t.name order by x.n desc, t.name)
      from (
        select st.tag_id, count(*) as n
        from public.list_songs ls join public.song_tags st on st.song_id = ls.song_id
        where ls.list_id = l.id
        group by st.tag_id
        order by n desc
        limit 8
      ) x join public.tags t on t.id = x.tag_id
    ), '{}'),
    l.created_at, l.updated_at
  from public.lists l
  left join public.profiles p on p.id = l.owner_id
  where exists (select 1 from public.list_songs ls where ls.list_id = l.id)
  order by l.updated_at desc
$$;

grant execute on function public.catalog() to anon, authenticated;

-- Egy lista az app formátumában (GET /api/lists/<slug>); null, ha nincs ilyen.
create or replace function public.list_detail(p_slug text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'name', l.name,
    'owner', p.nickname,
    'createdAt', l.created_at,
    'updatedAt', l.updated_at,
    'songs', coalesce((
      select jsonb_agg(jsonb_build_object(
          'spotifyId', s.spotify_id,
          'title', s.title,
          'artist', s.artist,
          'releaseYear', s.release_year,
          'tags', coalesce((
            select jsonb_agg(t.name order by t.name)
            from public.song_tags st join public.tags t on t.id = st.tag_id
            where st.song_id = s.id
          ), '[]'::jsonb)
        ) order by ls.position)
      from public.list_songs ls join public.songs s on s.id = ls.song_id
      where ls.list_id = l.id
    ), '[]'::jsonb)
  )
  from public.lists l
  left join public.profiles p on p.id = l.owner_id
  where l.slug = p_slug
$$;

grant execute on function public.list_detail(text) to anon, authenticated;

-- Tagek használati számmal (a feltöltő felület ajánlójához és szűrőjéhez).
create or replace function public.tag_usage() returns table (name text, song_count integer)
language sql stable security invoker set search_path = '' as $$
  select t.name, (select count(*)::integer from public.song_tags st where st.tag_id = t.id)
  from public.tags t
  order by t.name
$$;

grant execute on function public.tag_usage() to anon, authenticated;
