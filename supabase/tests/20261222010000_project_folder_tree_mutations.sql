-- Run on a local database with the project folder migration applied.
begin;

do $$
declare
  main_id constant uuid := 'ca000000-0000-4000-8000-000000000001';
  other_id constant uuid := 'ca000000-0000-4000-8000-000000000002';
  root_id constant uuid := 'ca000000-0000-4000-8000-000000000003';
  hidden_id constant uuid := 'ca000000-0000-4000-8000-000000000004';
  leaf_id constant uuid := 'ca000000-0000-4000-8000-000000000005';
  foreign_id constant uuid := 'ca000000-0000-4000-8000-000000000006';
  locked_id constant uuid := 'ca000000-0000-4000-8000-000000000007';
  archive_id constant uuid := 'ca000000-0000-4000-8000-000000000008';
  upload_id uuid;
  upload_status text;
  moved jsonb;
  deleted uuid[];
begin
  insert into public.projects (id, name) values (main_id, '__Folder tree test'), (other_id, '__Other project test');
  insert into public.project_folders (id, project_id, name, parent_id, access_mode, password_hash) values
    (root_id, main_id, 'Root', null, 'public', null),
    (hidden_id, main_id, 'Hidden', root_id, 'hidden', null),
    (leaf_id, main_id, 'Leaf', hidden_id, 'public', null),
    (foreign_id, other_id, 'Foreign', null, 'public', null),
    (locked_id, main_id, 'Locked', root_id, 'password_protected', 'test-hash'),
    (archive_id, main_id, 'Archive', null, 'hidden', null);
  insert into public.photos (global_photo_id, project_id, file_name, folder_id, is_published)
  values ('GP-TREE-HIDDEN', main_id, 'hidden.jpg', hidden_id, true),
         ('GP-TREE-LOCKED', main_id, 'locked.jpg', locked_id, true),
         ('GP-TREE-PUBLIC', main_id, 'public.jpg', leaf_id, true);

  begin
    perform public.reparent_project_folder(main_id, root_id, leaf_id);
    raise exception 'descendant reparent unexpectedly succeeded';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.reparent_project_folder(main_id, root_id, root_id);
    raise exception 'self reparent unexpectedly succeeded';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.reparent_project_folder(main_id, leaf_id, foreign_id);
    raise exception 'foreign parent unexpectedly accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.reparent_project_folder(main_id, foreign_id, root_id);
    raise exception 'foreign source unexpectedly accepted';
  exception when no_data_found then null;
  end;

  moved := public.reparent_project_folder(main_id, hidden_id, null);
  if moved->>'parent_id' is not null or moved->>'access_mode' is distinct from 'hidden'
    or (select parent_id from public.project_folders where id = leaf_id) is distinct from hidden_id
    or (select folder_id from public.photos where global_photo_id = 'GP-TREE-HIDDEN') is distinct from hidden_id
  then raise exception 'reparent did not preserve subtree, access, and photo assignment'; end if;
  moved := public.reparent_project_folder(main_id, hidden_id, root_id);
  if moved->>'parent_id' is distinct from root_id::text then raise exception 'cannot reparent back under destination'; end if;

  begin
    perform public.delete_project_folders(main_id, array[root_id, foreign_id]);
    raise exception 'foreign delete unexpectedly succeeded';
  exception when no_data_found then null;
  end;
  begin
    perform public.delete_project_folders(main_id, array[hidden_id]);
    raise exception 'delete of published hidden photos unexpectedly succeeded';
  exception when sqlstate 'P0010' then null;
  end;
  begin
    perform public.delete_project_folders(main_id, array[locked_id]);
    raise exception 'delete of published locked photos unexpectedly succeeded';
  exception when sqlstate 'P0010' then null;
  end;

  update public.photos set is_published = false where global_photo_id in ('GP-TREE-HIDDEN', 'GP-TREE-LOCKED');
  begin
    perform public.delete_project_folders(main_id, array[hidden_id]);
    raise exception 'delete of unpublished hidden photos unexpectedly succeeded';
  exception when sqlstate 'P0010' then null;
  end;
  update public.photos set metadata = jsonb_build_object('bin_id', 'test-bin') where global_photo_id = 'GP-TREE-LOCKED';
  begin
    perform public.delete_project_folders(main_id, array[locked_id]);
    raise exception 'delete of protected recycled photo unexpectedly succeeded';
  exception when sqlstate 'P0010' then null;
  end;
  update public.photos set folder_id = archive_id where global_photo_id in ('GP-TREE-HIDDEN', 'GP-TREE-LOCKED');

  foreach upload_status in array array['initiated', 'uploaded', 'processing', 'failed'] loop
    insert into public.upload_sessions
      (project_id, folder_id, file_name, file_size_bytes, checksum_sha256, status, source_bucket_name, source_object_key)
    values (main_id, locked_id, 'pending.jpg', 10, repeat('0', 64), upload_status, '__fake_bucket', 'synthetic-only')
    returning id into upload_id;
    begin
      perform public.delete_project_folders(main_id, array[root_id]);
      raise exception 'protected tree with % upload unexpectedly deleted', upload_status;
    exception when sqlstate 'P0011' then null;
    end;
    update public.upload_sessions set status = 'completed' where id = upload_id;
  end loop;

  deleted := public.delete_project_folders(main_id, array[root_id]);

  if cardinality(deleted) is distinct from 4
    or (select count(*) from public.project_folders where project_id = main_id) <> 1
    or not exists (select 1 from public.project_folders where id = foreign_id)
    or (select count(*) from public.photos where project_id = main_id and folder_id is null) <> 1
    or (select count(*) from public.photos where project_id = main_id and folder_id = archive_id) <> 2
    or (select count(*) from public.photos where project_id = main_id and is_published) <> 1
  then raise exception 'recursive delete failed to preserve the right photos/visibility'; end if;

  if has_function_privilege('anon', 'public.reparent_project_folder(uuid,uuid,uuid)', 'execute')
    or has_function_privilege('authenticated', 'public.delete_project_folders(uuid,uuid[])', 'execute')
    or not has_function_privilege('service_role', 'public.reparent_project_folder(uuid,uuid,uuid)', 'execute')
  then raise exception 'incorrect RPC grants'; end if;
end
$$;

rollback;
