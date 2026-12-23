-- The history read scans only bounded, accepted review-pair receipts in commit order.
CREATE INDEX command_receipts_review_batches
  ON command_receipts(position DESC, command_id DESC)
  WHERE type = 'agent.reviewBatch.start' AND outcome = 'accepted';
