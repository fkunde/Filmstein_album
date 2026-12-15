// Run from repository root with @electric-sql/pglite 0.6.3 available via NODE_PATH. Uses an isolated in-memory database.
import {createRequire} from "node:module";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const {PGlite}=createRequire(import.meta.url)("@electric-sql/pglite");
(async () => {
  const db = new PGlite();
  const id = "00000000-0000-0000-0000-000000000001";
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create table projects(id uuid primary key);insert into projects values('${id}');
 create table project_folders(id uuid,project_id uuid);
 create table admin_users(id uuid,username text);
 create table photos(project_id uuid,global_photo_id text,metadata jsonb,upload_source text,is_published boolean,updated_at timestamptz,folder_id uuid);
 create table photo_files(id uuid,photo_id text,processing_meta jsonb,version_no int,branch_type text,original_file_name text,file_name text,created_at timestamptz);
 create table upload_sessions(project_id uuid,created_by_admin_user_id uuid,status text,classification text,upload_source text,result_photo_id text,file_name text,result_original_file_id uuid,updated_at timestamptz);
 alter table upload_sessions add id uuid default gen_random_uuid(),add target_photo_id text,add matched_photo_id text,add upload_decision text,add upload_category text,add source_bucket_name text,add source_object_key text,add processing_error text;
 create table ftp_ingest_import_jobs(project_id uuid,buffer_job_id text,status text,updated_at timestamptz);
 create table live_viewers(project_id uuid,last_seen timestamptz);
 insert into photos values('${id}','a','{}','admin',true,now(),'${id}'),('${id}','b','{}','ftp',true,now(),null);
 insert into photo_files select gen_random_uuid(),p,'{"test":1}',v,'original',p||v,null,now() from (values('a',1),('a',2),('b',1)) t(p,v);
 grant all on all tables in schema public to service_role;`);
  await db.exec(
    readFileSync(
      "supabase/migrations/20261213210000_project_operations.sql",
      "utf8",
    ),
  );
  const q = async (s) => (await db.query(s)).rows[0];
  await db.exec("set role service_role");
  const action = (a, items) =>
    q(
      `select project_photo_action('${id}','test','${a}','${JSON.stringify(items)}')`,
    );
  await assert.rejects(action("trash", [{ photo: "a" }, { photo: "z" }]));
  assert.equal((await q("select count(*) n from project_events")).n, 0);
  await action("trash", [{ photo: "a", version: 2 }, { photo: "b" }]);
  const ev = await q("select id from project_events where photo_id='a'");
  assert.equal(
    (await q(`select project_monitor('${id}',current_date) s`)).s.total,
    1,
  );
  await action("restore", [{ photo: "a", event: ev.id }]);
  await assert.rejects(action("restore", [{ photo: "a", event: ev.id }]));
  assert.equal(
    (
      await q(
        "select count(*) n from photo_files where processing_meta='{\"test\":1}'",
      )
    ).n,
    2,
  );
  assert.equal(
    (
      await q(
        "select folder_id from photos where global_photo_id='a' and not is_published",
      )
    ).folder_id,
    id,
  );
  await action("publish", [{ photo: "a" }]);
  await db.exec(
    `insert into upload_sessions values('${id}',null,'processing','new_original','ftp','a','test',null,now());update upload_sessions set status='completed'`,
  );
  assert.equal(
    (await q("select count(*) n from project_events where action='upload'")).n,
    1,
  );
  await db.exec(`insert into photos values('${id}','c','{"pending_upload":{"session_id":"${id}"}}','admin',false,now(),null);
 insert into upload_sessions(id,project_id,target_photo_id,status,classification,source_bucket_name,source_object_key,updated_at) values('${id}','${id}','c','failed','new_original','bucket','key',now())`);
  assert.equal(
    (await q(`select project_monitor('${id}',current_date) s`)).s.failures[0]
      .retry,
    id,
  );
  await q(`select retry_project_upload('${id}','${id}','tester')`);
  await assert.rejects(
    q(`select retry_project_upload('${id}','${id}','tester')`),
  );
  await action("trash", [{photo:"a",version:2}]);
  await action("trash", [{photo:"a",version:1}]);
  const {entries}=await q(`select jsonb_agg(jsonb_build_object('photo',photo_id,'event',id) order by photo_id) entries
    from project_events where action='trash' and restored_at is null`);
  assert.equal(entries.length,3);
  await assert.rejects(action("restore",[entries[0],{photo:"b",event:ev.id}]));
  assert.equal((await q("select count(*) n from photo_files where processing_meta->>'bin_id' is not null")).n,3);
  await action("restore",entries);
  assert.equal((await q("select count(*) n from photo_files where processing_meta->>'bin_id' is not null")).n,0);
  assert.equal((await q("select count(*) n from photos where is_published")).n,0);
  await db.exec("set role anon");
  await assert.rejects(q("select * from project_events"));
  await assert.rejects(action("trash", [{ photo: "a" }]));
  console.log(
    "passed: rollback, version bin, whole photo, monitor, restoration, folder, publish, upload audit, access",
  );
  await db.close();
})().catch((e) => {
  console.error(e.message, e.position, e.where);
  process.exit(1);
});
