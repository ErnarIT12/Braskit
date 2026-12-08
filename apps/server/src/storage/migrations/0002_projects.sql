-- One project for each folder. The path key is the folder's canonical path, folded where the
-- filesystem ignores case.
CREATE UNIQUE INDEX projection_rows_projects_path_key
  ON projection_rows(json_extract(data, '$.pathKey'))
  WHERE collection = 'projects';
