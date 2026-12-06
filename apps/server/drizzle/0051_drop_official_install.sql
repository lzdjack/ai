-- 06 §12.6 第 3 条 (M2v-7): nothing comes installed any more, so the per-workspace look-outs that installed
-- the official integrations go. What they installed stays. (work_items lets cc_migrator through: cc_definer.)
delete from work_items where kind = 'official_install';
