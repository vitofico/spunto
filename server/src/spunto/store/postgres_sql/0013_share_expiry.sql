-- Existing grants stay permanent. A conflict copy inherits its grant's deadline.
ALTER TABLE public.spunto_note_share ADD COLUMN expires_at TIMESTAMPTZ;
CREATE INDEX note_share_inbox ON public.spunto_note_share
 (grantee_id,created_at DESC,workspace_id DESC,note_id DESC);
CREATE INDEX note_share_outbox ON public.spunto_note_share
 (workspace_id,created_at DESC,note_id DESC,grantee_id DESC);

-- Narrow, transactional bridges between access metadata and scoped note writes.
CREATE OR REPLACE FUNCTION spunto.lock_shared_note(target_note TEXT) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE access_role TEXT;
BEGIN
 SELECT role INTO access_role FROM public.spunto_note_share
 WHERE workspace_id=nullif(current_setting('spunto.workspace_id',true),'')
 AND note_id=target_note AND grantee_id=nullif(current_setting('spunto.user_id',true),'')
 AND (expires_at IS NULL OR expires_at>clock_timestamp())
 FOR SHARE;
 RETURN access_role;
END;
$$;
CREATE OR REPLACE FUNCTION spunto.grant_conflict_copy(original_note TEXT, conflict_note TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE original_grant public.spunto_note_share%ROWTYPE;
DECLARE space TEXT := nullif(current_setting('spunto.workspace_id',true),'');
DECLARE account TEXT := nullif(current_setting('spunto.user_id',true),'');
BEGIN
 SELECT * INTO original_grant FROM public.spunto_note_share
 WHERE workspace_id=space AND note_id=original_note AND grantee_id=account AND role='editor'
 AND (expires_at IS NULL OR expires_at>clock_timestamp())
 FOR SHARE;
 IF NOT FOUND OR NOT EXISTS (
   SELECT 1 FROM spunto.note WHERE workspace_id=space AND id=conflict_note
   AND conflict_of=original_note AND created_by='share:'||account
 ) THEN RAISE EXCEPTION 'shared conflict is unavailable'; END IF;
 INSERT INTO public.spunto_note_share(workspace_id,note_id,grantee_id,role,created_by,created_at,expires_at)
 VALUES(space,conflict_note,account,'editor',original_grant.created_by,
        (extract(epoch FROM clock_timestamp())*1000)::BIGINT,original_grant.expires_at)
 ON CONFLICT DO NOTHING;
END;
$$;
