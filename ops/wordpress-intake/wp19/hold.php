<?php
declare(strict_types=1);

namespace FAI\WP19;

use FAI\VNX02\Plugin;
use WPForms\Pro\Tasks\Actions\PurgeEntriesTask;

// Inert, request-local qualification adapter. Never infer global quiescence from one request.
final class Hold
{
    // Keep each accepted request leased until PHP shutdown, even if the request has other hooks.
    private static array $inFlight = [];

    private static function retentionTargets(): void
    {
        foreach ([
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
        foreach ([
            ['init', 'recoverQueue', 10],
            [Plugin::CRON_HOOK, 'runWorker', 10],
            ['wpforms_process_complete', 'captureSubmission', 100],
        ] as [$tag, $callback, $priority]) {
            if (!remove_action($tag, [Plugin::class, $callback], $priority)) {
                throw new \RuntimeException('HOOK_DRIFT');
            }
        }
        add_filter('wpforms_process_initial_errors', static function ($errors, $form) use ($barrier) {
            $id = (int) ($form['id'] ?? 0);
            if (in_array($id, [4, 19], true)) {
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
        $held = [Plugin::CRON_HOOK, 'wpforms_purge_old_entries'];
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
            array_filter($tasks, static fn($task) => $task !== PurgeEntriesTask::class), PHP_INT_MAX);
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
        foreach (['wpforms_purge_old_entries', 'wpforms_builder_save_form'] as $hook) {
            add_action($hook, static function () { self::retentionTargets(); }, PHP_INT_MIN, 0);
        }
    }
}
