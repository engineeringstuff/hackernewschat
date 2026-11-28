ALTER TABLE claim_proofs ADD COLUMN purpose TEXT NOT NULL DEFAULT 'verify';

UPDATE claim_proofs
   SET purpose = 'recover'
 WHERE token_hash IN (SELECT proof_hash FROM claim_recoveries);
