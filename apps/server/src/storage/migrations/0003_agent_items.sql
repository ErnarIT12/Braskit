-- Reads of one session's transcript, in order of position.
CREATE INDEX projection_rows_agent_items
  ON projection_rows(json_extract(data, '$.sessionId'), json_extract(data, '$.seq'))
  WHERE collection = 'agent_items';
-- Messages waiting in a session's queue, looked up each time a turn ends.
CREATE INDEX projection_rows_agent_queue
  ON projection_rows(json_extract(data, '$.sessionId'))
  WHERE collection = 'agent_items' AND json_extract(data, '$.delivery') = 'queued';
