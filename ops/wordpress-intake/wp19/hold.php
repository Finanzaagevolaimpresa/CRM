<?php
declare(strict_types=1);

namespace FAI\WP19;

use FAI\VNX02\Plugin;
use WPForms\Pro\Tasks\Actions\PurgeEntriesTask;
use WPForms\Pro\Tasks\Actions\PurgeTemplateEntryTask;
use WPForms\Tasks\Actions\PurgeSpamTask;

// No installation on include. A PHP hook is only one part of the intake fence.
final class Hold
{
    // Keep each accepted request leased until PHP shutdown, even if the request has other hooks.
    private static array $inFlight = [];

    private static function retentionTargets(): void
    {
        foreach ([
            ['wpforms_process_purge_spam', PurgeSpamTask::class, 'process'],
            ['wpforms_purge_template_entry', PurgeTemplateEntryTask::class, 'process'],
            ['wpforms_process_entry_saved', PurgeTemplateEntryTask::class, 'add_task'],
            ['wpforms_purge_old_entries', PurgeEntriesTask::class, 'process'],
            ['wpforms_builder_save_form', 'WPForms\Pro\Admin\Builder\PurgeEntries', 'manage_scheduled_task'],
        ] as [$hook, $class, $method]) {
            foreach (($GLOBALS['wp_filter'][$hook]->callbacks ?? []) as $priority => $callbacks) {
                foreach ($callbacks as $callback) {
                    $fn = $callback['function'];
                    if (is_array($fn) && is_object($fn[0]) && get_class($fn[0]) === $class && $fn[1] === $method) {
                        remove_action($hook, $fn, $priority);
                    }
                }
            }
        }
    }

    public static function attach(?Barrier $barrier = null): void
    {
        if (PHP_SAPI !== 'cli' || !defined('FAI_WP19_SYNTHETIC') || FAI_WP19_SYNTHETIC !== true) {
            throw new \RuntimeException('DISCONNECTED_FIXTURE_ONLY');
        }
        self::protect($barrier);
    }

    /** Invoked by the frozen, attempt-specific MU bootstrap, not by a web parameter. */
    public static function installed(string $attempt): void
    {
        if (!defined('WPMU_PLUGIN_DIR') || WPMU_PLUGIN_DIR !== '/var/www/html/wp-content/mu-plugins'
            || __DIR__ !== WPMU_PLUGIN_DIR . '/wp19-b' || !preg_match('/\A[0-9a-f]{64}\z/D', $attempt)
            || !defined('ABSPATH') || ABSPATH !== '/var/www/html/'
            || ($GLOBALS['wpdb']->prefix ?? '') !== 'fai_') {
            throw new \RuntimeException('WP19_INSTALLATION_DRIFT');
        }
        // Only the controlled publication can write this witness. No timer reopens the forms.
        $path = __DIR__ . '/forms-only.php';
        clearstatcache(true, $path);
        $stat = @lstat($path);
        $forms = $stat && $stat['uid'] === 0 && $stat['nlink'] === 1 && ($stat['mode'] & 0170022) === 0100000
            && realpath($path) === $path && file_get_contents($path) === "<?php exit; // FORMS_ONLY " . $attempt . "\n";
        self::protect(null, $forms);
    }

    private static function protect(?Barrier $barrier, bool $forms = false): void
    {
        foreach ([
            ['init', 'recoverQueue', 10],
            [Plugin::CRON_HOOK, 'runWorker', 10],
            ['wpforms_process_complete', 'captureSubmission', 100],
        ] as [$tag, $callback, $priority]) {
            if (!remove_action($tag, [Plugin::class, $callback], $priority)) {
                throw new \RuntimeException('HOOK_DRIFT');
            }
        }
        add_filter('wpforms_process_initial_errors', static function ($errors, $form) use ($barrier, $forms) {
            $id = (int) ($form['id'] ?? 0);
            if (!$forms && in_array($id, [4, 19], true)) {
                if ($barrier !== null) {
                    try {
                        self::$inFlight[] = $barrier->enter(wp_doing_ajax() ? 'ajax' : 'web');
                        return $errors;
                    } catch (\Throwable) {
                        // Missing, expired or contested control never grants admission.
                    }
                }
                $errors[$id]['header'] = 'Manutenzione temporanea. Invio non acquisito.';
            }
            return $errors;
        }, PHP_INT_MAX, 2);
        // Also bound the public save method, which can be called without process().
        add_action('wpforms_process_entry_save', static function ($fields, $entry, $id) use ($forms, $barrier) {
            if (!$forms && in_array((int) $id, [4, 19], true)) {
                if ($barrier === null) {
                    throw new \RuntimeException('WP19_SAVE_HELD');
                }
                self::$inFlight[] = $barrier->enter(wp_doing_ajax() ? 'ajax' : 'web');
            }
        }, PHP_INT_MIN, 3);
        $held = [Plugin::CRON_HOOK, 'wpforms_purge_old_entries', 'wpforms_process_purge_spam',
            'wpforms_purge_template_entry'];
        // Pinned DBStore appends this fragment after the WHERE conditions in its claim SELECT.
        // Leave already scheduled housekeeping unclaimed, even when unrelated actions run.
        add_filter('action_scheduler_claim_actions_order_by', static function ($order) use ($held) {
            if ($order !== 'ORDER BY priority ASC, attempts ASC, scheduled_date_gmt ASC, action_id ASC') {
                throw new \RuntimeException('WP19_SCHEDULER_DRIFT');
            }
            return "AND hook NOT IN ('" . implode("','", $held) . "') " . $order;
        }, PHP_INT_MAX);
        // Keep the ordinary queue sealed at the database adapter, even on a manual worker call.
        // Stop direct native methods before selecting an entry, filesystem action or delete.
        add_filter('query', static function ($sql) {
            if (preg_match('/\b[a-z0-9_]*fai_vnx02_lead_queue\b/i', $sql)
                && (!preg_match('/\A\s*(?:SELECT|SHOW|DESCRIBE)\b/i', $sql)
                    || preg_match('/\bFOR\s+UPDATE\b/i', $sql))) {
                throw new \RuntimeException('WP19_ORDINARY_QUEUE_HELD');
            }
            foreach (debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS) as $frame) {
                if (in_array($frame['class'] ?? null, [PurgeEntriesTask::class, PurgeTemplateEntryTask::class,
                    PurgeSpamTask::class], true) && ($frame['function'] ?? null) === 'process'
                    || ($frame['class'] ?? null) === 'WPForms_Entry_Handler' && ($frame['function'] ?? null) === 'purge_spam') {
                    throw new \RuntimeException('WP19_NATIVE_RETENTION_HELD');
                }
            }
            return $sql;
        }, PHP_INT_MAX);
        foreach (['pre_schedule_event', 'pre_reschedule_event'] as $hook) {
            add_filter($hook, static fn($pre, $event) =>
                in_array($event->hook, $held, true) ? false : $pre, PHP_INT_MAX, 2);
        }
        // wp-cron would otherwise unschedule a pre-existing event even with its callback absent.
        add_filter('pre_get_ready_cron_jobs', static function ($pre) use ($held) {
            $ready = [];
            $now = microtime(true);
            foreach (($pre ?? _get_cron_array()) as $time => $hooks) {
                if ($time > $now) { continue; }
                $ordinary = array_diff_key($hooks, array_flip($held));
                if ($ordinary) { $ready[$time] = $ordinary; }
            }
            return $ready;
        }, PHP_INT_MAX);
        // The builder also exposes a direct PHP method outside the normal save hook.
        foreach (['enqueue_async' => 2, 'schedule_single' => 3, 'schedule_recurring' => 4,
                  'schedule_cron' => 4] as $suffix => $arity) {
            add_filter('pre_as_' . $suffix . '_action', static function (...$args) use ($held) {
                return in_array(end($args), $held, true) ? 0 : $args[0];
            }, PHP_INT_MAX, $arity);
        }
        add_filter('wpforms_tasks_get_tasks', static fn($tasks) =>
            array_filter($tasks, static fn($task) => !in_array($task,
                [PurgeEntriesTask::class, PurgeSpamTask::class, PurgeTemplateEntryTask::class], true)), PHP_INT_MAX);
        // A direct process() bypasses the scheduler. The pinned vendor code requests the forms
        // before selecting entries or deleting uploads. Fail there, without changing any settings.
        add_filter('wpforms_get_form_args', static function ($args) {
            foreach (debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS) as $frame) {
                if (($frame['class'] ?? null) === PurgeEntriesTask::class && $frame['function'] === 'process') {
                    throw new \RuntimeException('WP19_NATIVE_RETENTION_HELD');
                }
            }
            return $args;
        }, PHP_INT_MAX);
        self::retentionTargets();
        // Keep the hold on the next dispatch if a task was registered late.
        foreach (['wpforms_purge_old_entries', 'wpforms_builder_save_form', 'wpforms_process_purge_spam',
                  'wpforms_purge_template_entry', 'wpforms_process_entry_saved'] as $hook) {
            add_action($hook, static function () { self::retentionTargets(); }, PHP_INT_MIN, 0);
        }
    }
}
