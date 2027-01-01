-- First restore process-xero-imports v41, then remove this additive RPC. Retain promoted invoice files/history.
drop function if exists public.promote_verified_xero_pdf_revision(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,text,bigint,text,text,bigint,text,uuid,uuid,text,uuid,uuid,bigint,text);
