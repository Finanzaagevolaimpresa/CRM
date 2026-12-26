<?php
declare(strict_types=1);

namespace WPForms\Pro\Tasks\Actions {
    // The licensed vendor task is represented by a destructive-effect counter, not copied.
    final class PurgeEntriesTask {
        public function __construct() { add_action('wpforms_purge_old_entries', [$this, 'process']); }
        public function process(): void {
            apply_filters('wpforms_get_form_args', ['numberposts' => -1], '');
            $GLOBALS['effects']['deletes']++;
        }
    }
}
namespace WPForms\Pro\Admin\Builder {
    final class PurgeEntries {
        public function __construct() { add_action('wpforms_builder_save_form', [$this, 'manage_scheduled_task'], 10, 2); }
        public function manage_scheduled_task(): void { $GLOBALS['effects']['scheduled']++; }
    }
}
namespace {
    use FAI\VNX02\Plugin;
    use FAI\WP19\Hold;
    use WPForms\Pro\Tasks\Actions\PurgeEntriesTask;

    if (PHP_SAPI !== 'cli' || array_values(array_diff(scandir('/sys/class/net'), ['.', '..'])) !== ['lo']) {
        throw new RuntimeException('LOOPBACK_REQUIRED');
    }
    const FAI_WP19_SYNTHETIC = true;
    const CORE = '/usr/src/wordpress/wp-includes/';
    require CORE . 'plugin.php';
    require __DIR__ . '/../../integrations/wordpress/fai-secure-lead-connector/includes/class-plugin.php';
    require __DIR__ . '/../../ops/wordpress-intake/wp19/hold.php';
    function ensure19(bool $ok): void { if (!$ok) { throw new RuntimeException('BARRIER'); } }

    $effects = ['deletes' => 0, 'scheduled' => 0, 'ordinary' => 0];
    add_action('unrelated_task', static function () { $GLOBALS['effects']['ordinary']++; });
    new PurgeEntriesTask();
    new WPForms\Pro\Admin\Builder\PurgeEntries();
    // Positive control that the synthetic hooks actually run before the hold.
    do_action('wpforms_purge_old_entries');
    do_action('wpforms_builder_save_form', 19, []);
    ensure19($effects === ['deletes' => 1, 'scheduled' => 1, 'ordinary' => 0]);
    add_action('init', [Plugin::class, 'recoverQueue']);
    add_action(Plugin::CRON_HOOK, [Plugin::class, 'runWorker']);
    add_action('wpforms_process_complete', [Plugin::class, 'captureSubmission'], 100, 4);
    Hold::attach();
    foreach ([4, 19] as $n) {
        ensure19(isset(apply_filters('wpforms_process_initial_errors', [], ['id' => $n])[$n]['header']));
    }
    ensure19(apply_filters('wpforms_process_initial_errors', [], ['id' => 6]) === []);
    ensure19(has_action('init', [Plugin::class, 'recoverQueue']) === false);
    ensure19(has_action('wpforms_process_complete', [Plugin::class, 'captureSubmission']) === false);
    ensure19(has_action(Plugin::CRON_HOOK, [Plugin::class, 'runWorker']) === false);
    ensure19(apply_filters('pre_schedule_event', null, (object) ['hook' => Plugin::CRON_HOOK]) === false);
    ensure19(apply_filters('pre_schedule_event', null, (object) ['hook' => 'unrelated_task']) === null);
    ensure19(apply_filters('wpforms_tasks_get_tasks', ['ordinary', PurgeEntriesTask::class]) === ['ordinary']);
    for ($i = 0; $i < 3; $i++) {
        new PurgeEntriesTask();
        do_action('wpforms_purge_old_entries');
        do_action('wpforms_builder_save_form', 19, []);
        do_action(Plugin::CRON_HOOK);
        do_action('unrelated_task');
    }
    ensure19($effects === ['deletes' => 1, 'scheduled' => 1, 'ordinary' => 3]);
    // The pinned WPForms handler reads form arguments even on a direct PHP invocation.
    ensure19(apply_filters('wpforms_get_form_args', ['numberposts' => -1], '') === ['numberposts' => -1]);
    $blocked = 0;
    foreach ([1, 2] as $cycle) {
        try { (new PurgeEntriesTask())->process(); }
        catch (RuntimeException $error) {
            ensure19($error->getMessage() === 'WP19_NATIVE_RETENTION_HELD');
            $blocked++;
        }
    }
    ensure19($blocked === 2 && $effects['deletes'] === 1);
    echo "PASS scoped hook hold, late registration, modeled direct PHP calls, ordinary hooks unchanged\n";
}
