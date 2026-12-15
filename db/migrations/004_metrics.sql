-- Numbers for the before-and-after story. Read by the dashboard and the MCP server.

create view v_intake_metrics with (security_invoker = true) as
select count(*)                                                      as work_orders,
       count(*) filter (where status = 'auto_saved'
                        or (status = 'approved' and min_confidence >= (select value from settings where key = 'confidence_threshold')))
                                                                     as auto_saved,
       count(*) filter (where status = 'needs_review')               as waiting_review,
       round(100.0 * count(*) filter (where status = 'auto_saved'
                        or (status = 'approved' and min_confidence >= (select value from settings where key = 'confidence_threshold')))
             / nullif(count(*), 0), 1)                               as auto_saved_pct
from work_orders where source <> 'mcp_draft';

create view v_check_metrics with (security_invoker = true) as
select count(distinct r.estimate_id)                                           as estimates_checked,
       count(distinct r.estimate_id) filter (where not r.passed)               as estimates_flagged,
       (select count(*) from check_results cr where not cr.ok)                 as mismatches_caught,
       round(100.0 * count(distinct r.estimate_id) filter (where not r.passed)
             / nullif(count(distinct r.estimate_id), 0), 1)                    as flagged_pct
from check_runs r;

create view v_rule_catches with (security_invoker = true) as
select rule, count(*) filter (where not ok) as catches, count(*) as runs
from check_results group by rule order by catches desc;

grant select on v_intake_metrics, v_check_metrics, v_rule_catches to lonestar_api;
grant select on v_intake_metrics to lonestar_mcp;
grant select on settings to lonestar_mcp;
create policy mcp_read on settings for select to lonestar_mcp using (key = 'confidence_threshold');
