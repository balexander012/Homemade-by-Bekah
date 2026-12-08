import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exposeGallery } from "../lib/bakery-product-photos";
import { productCrop, renderProductPhoto } from "../lib/product-photo-processing";

const photo = "20000000-0000-4000-8000-000000000001";
const reused = "20000000-0000-4000-8000-000000000002";
const recipe = "20000000-0000-4000-8000-000000000003";
const outsiderPhoto = "20000000-0000-4000-8000-000000000004";
const workspace = "30000000-0000-4000-8000-000000000001";
const otherWorkspace = "30000000-0000-4000-8000-000000000002";
const actor = "40000000-0000-4000-8000-000000000001";
const otherActor = "40000000-0000-4000-8000-000000000002";
const releaseA = "50000000-0000-4000-8000-000000000001";
const releaseB = "50000000-0000-4000-8000-000000000002";
const releaseC = "50000000-0000-4000-8000-000000000003";
const dough = "fixture-rolls";
const crop = { x:0.5,y:0.5,zoom:1,rotation:0 as const };
const items=[{ photoId:photo,alt:"Breakfast rolls",crop }, { photoId:reused,alt:"A closer view of the rolls",crop }];

describe("Product photo release snapshots", () => {
  const db=new PGlite();
  async function read<T>(sql: string, params: unknown[] = []) {
    return (await db.query<{ result: T }>(sql, params)).rows[0].result;
  }

  beforeAll(async () => {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      insert into storage.buckets values('baking-photos','baking-photos',false,15728640,array['image/png']);
      create table public.workspaces(id uuid primary key);
      create table public.workspace_members(workspace_id uuid,user_id uuid);
      create table public.recipe_photos(id uuid,workspace_id uuid,state text,path text,thumb_path text,original_filename text,caption text,width int,height int);
      grant select on public.workspace_members to service_role;
      insert into public.workspaces values ('${workspace}'),('${otherWorkspace}');
      insert into public.workspace_members values ('${workspace}','${actor}'),('${otherWorkspace}','${otherActor}');
      insert into public.recipe_photos values
        ('${recipe}','${workspace}','stored','${workspace}/recipes/existing/source','${workspace}/recipes/existing/preview','Existing.png','Existing recipe',400,400),
        ('${outsiderPhoto}','${otherWorkspace}','stored','${otherWorkspace}/recipes/existing/source','${otherWorkspace}/recipes/existing/preview','Other.png','Other recipe',400,400);
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/202612070034_product_photo_publication.sql",import.meta.url),"utf8"));
  });
  afterAll(() => db.close());

  it("separates drafts and original paths, checks revisions and restores published ordering", async () => {
    const buckets=await db.query<{ public:boolean }>("select public from storage.buckets order by id");
    expect(buckets.rows).toEqual([{public:false},{public:false}]);
    await db.exec("set role authenticated");
    await expect(db.query("select public.bakery_photo_public_feed($1,null)",[workspace])).rejects.toMatchObject({code:"42501"});
    await db.exec("reset role; set role service_role");
    await expect(db.query("select public.bakery_photo_snapshot($1,$2)",[workspace,otherActor])).rejects.toMatchObject({code:"42501"});
    await expect(db.query("select public.bakery_photo_register($1,$2,$3)",[workspace,actor,{id:photo,recipePhotoId:outsiderPhoto}])).rejects.toMatchObject({code:"23514"});
    const original={ id:photo,filename:"Breakfast rolls.jpeg",caption:"",width:400,height:400 };
    const register=()=>read("select public.bakery_photo_register($1,$2,$3) result",[workspace,actor,original]);
    await expect(register()).resolves.toBe(photo);
    await expect(register()).resolves.toBe(photo);
    await expect(read("select public.bakery_photo_register($1,$2,$3) result",[workspace,actor,{id:reused,recipePhotoId:recipe}])).resolves.toBe(reused);

    const save=(revision:number,entries:typeof items)=>db.query("select public.bakery_photo_save($1,$2,$3,$4,$5::jsonb)",
      [workspace,actor,dough,revision,JSON.stringify(entries)]);
    const feed=()=>read<unknown[]>("select public.bakery_photo_public_feed($1,$2) result",[workspace,dough]);
    const commit=(revision:number,release:string,restore:string|null=null)=>db.query("select public.bakery_photo_commit($1,$2,$3,$4,$5,$6)",
      [workspace,actor,dough,revision,release,restore]);
    const deliverable=(release:string,id:string)=>read("select public.bakery_photo_is_deliverable($1,$2,$3,$4) result",[workspace,dough,release,id]);

    await expect(save(0,[items[0],items[0]])).rejects.toMatchObject({code:"23514"});
    await save(0,items);
    await expect(feed()).resolves.toEqual([]);
    await expect(deliverable(releaseA,photo)).resolves.toBe(false);
    await expect(commit(0,releaseA)).rejects.toMatchObject({code:"40001"});
    await commit(1,releaseA);
    const published=await feed();
    expect(published).toMatchObject([{ productId:dough,revision:releaseA, photos:[
      {id:photo,alt:items[0].alt,position:1,primary:true},{id:reused,position:2,primary:false},
    ] }]);
    expect(JSON.stringify(published)).not.toContain(workspace);
    expect(JSON.stringify(published)).not.toContain("baking-photos");
    expect(JSON.stringify(published)).not.toContain("crop");
    await expect(deliverable(releaseA,photo)).resolves.toBe(true);

    await db.query("select public.bakery_photo_verify($1,$2,$3,$4)",[workspace,actor,dough,releaseA]);
    await save(2,[items[1]]);
    await expect(feed()).resolves.toEqual(published);
    await commit(3,releaseB);
    await expect(deliverable(releaseA,photo)).resolves.toBe(false);
    await expect(deliverable(releaseB,reused)).resolves.toBe(true);
    await expect(deliverable(releaseB,photo)).resolves.toBe(false);
    await commit(4,releaseC,releaseA);
    await expect(feed()).resolves.toMatchObject([{revision:releaseC,photos:[
      {id:photo,position:1,primary:true}, {id:reused,position:2,primary:false},
    ]}]);
    const snapshot=await read("select public.bakery_photo_snapshot($1,$2) result",[workspace,actor]);
    expect(snapshot).toMatchObject({galleries:[{draft:[items[1]],live:items,revision:5,verifiedAt:null,history:[
      {id:releaseC},{id:releaseB},{id:releaseA},
    ]}]});
    await expect(read("select public.bakery_photo_is_deliverable($1,$2,$3,$4) result",[otherWorkspace,dough,releaseC,photo]))
      .resolves.toBe(false);
  });
});

it("crops oriented images and delivers only stripped 1:1 and 4:5 derivatives",async () => {
  const testImage=await sharp({create:{width:400,height:600,channels:3,background:"orange"}}).jpeg()
    .withExif({IFD0:{Copyright:"test private metadata"}}).toBuffer();
  const copy = new Blob([Uint8Array.from(testImage)],{type:"image/jpeg"});
  const result=await renderProductPhoto(copy,{...crop,rotation:90,zoom:1.5});
  for (const [name,width,height] of [["portrait",960,1200],["thumb",240,240]] as const) {
    const meta=await sharp(result[name]).metadata();
    expect(meta).toMatchObject({ format:"webp",width,height });
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
  }
  expect(productCrop(400,600,{...crop,x:1,y:0,zoom:2},"portrait")).toEqual({left:200,top:0,width:200,height:250});
  await expect(renderProductPhoto(new Blob(["<svg/>"],{type:"image/svg+xml"}),crop)).rejects.toMatchObject({status:422});
  const published=exposeGallery({productId:dough,revision:releaseA,publishedAt:"fixture",photos:[{id:photo,alt:"Rolls",position:1,primary:true}]},
    "https://bakery.example");
  expect(published.photos[0].portrait.url).toBe(`https://bakery.example/api/bakery/published-photo/${dough}/${releaseA}/${photo}/portrait`);
});
