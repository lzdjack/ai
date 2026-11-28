-- P8d (docs/06 §5.9): a step's Skills carry their own mode. skill_bindings
--   {skill_ids[], override_mode, node_instructions} -> {skills: [{skill_id, mode}], node_instructions}
-- in published nodes and in unpublished drafts. A format change, not a business edit: the audit
-- probe and FORCE RLS are lifted for the rewrite (the owner then sees every workspace) and the
-- repeatable security.sql, applied right after the migrations, puts both back.
alter table workflow_nodes no force row level security;--> statement-breakpoint
alter table workflow_templates no force row level security;--> statement-breakpoint
drop trigger if exists cc_audit_probe on workflow_nodes;--> statement-breakpoint
drop trigger if exists cc_audit_probe on workflow_templates;--> statement-breakpoint
create function cc_tmp_skill_mounts(b jsonb) returns jsonb language sql immutable as $$
  select case when b ? 'skills' then b else jsonb_build_object(
    'skills', coalesce((
      select jsonb_agg(jsonb_build_object('skill_id', id, 'mode', coalesce(b->>'override_mode', 'merge')))
      from jsonb_array_elements_text(coalesce(b->'skill_ids', '[]'::jsonb)) as id
    ), '[]'::jsonb),
    'node_instructions', coalesce(b->>'node_instructions', '')
  ) end
$$;--> statement-breakpoint
update workflow_nodes set skill_bindings = cc_tmp_skill_mounts(skill_bindings);--> statement-breakpoint
update workflow_templates set draft = jsonb_set(draft, '{nodes}', (
  select coalesce(jsonb_agg(jsonb_set(n, '{skill_bindings}', cc_tmp_skill_mounts(n->'skill_bindings')) order by i), '[]'::jsonb)
  from jsonb_array_elements(draft->'nodes') with ordinality as x(n, i)
)) where draft is not null and jsonb_typeof(draft->'nodes') = 'array';--> statement-breakpoint
drop function cc_tmp_skill_mounts(jsonb);
