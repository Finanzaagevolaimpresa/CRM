<?php
declare(strict_types=1);

// Optional, licensed input mounted read-only. The fake scheduler backend never queues anything.
namespace WPForms\Tasks {
    final class Meta {}
    final class Tasks { public const GROUP = 'wp19-fixture'; }
}
namespace {
    use FAI\VNX02\Plugin;
    use FAI\WP19\{Barrier, Hold};
    use WPForms\Pro\Tasks\Actions\PurgeEntriesTask;
    use WPForms\Pro\Admin\Builder\PurgeEntries;

    require __DIR__ . '/barrier.php';
    require __DIR__ . '/../../ops/wordpress-intake/wp19/hold.php';
    require __DIR__ . '/../../integrations/wordpress/fai-secure-lead-connector/includes/class-plugin.php';
    $mode = $argv[1];
    $gate = new Barrier($argv[2]);
    $phase = $argv[3];
    const ABSPATH = '/usr/src/wordpress/';
    const CORE = ABSPATH . 'wp-includes/';
    const ARCHIVE = '/input/source.zip';
    const DAY_IN_SECONDS = 86400;
    function pin19(string $path, string $pin): void {
        insist19(hash_file('sha256', $path) === $pin, 'FILE_DRIFT');
    }
    pin19(ARCHIVE, '0e3fba8ed7388c816790ff5580984cdf599b638d92d64f6ffd5ffc2a1b200db2');
    pin19(CORE.'plugin.php','d70b9e18d34ab3fe46e15548a5e8e089ea5920832f06a4d89a9d64b2f7938b0d');
    pin19(CORE.'class-wp-hook.php','b839c0e5672246bca8db1ab781ec8835f7732f253c375a237cbf6ec536e8d12e');
    pin19(CORE.'cron.php','dc27910a1ad004eb2aaabc19352246cc0b9e601bf2da870e141646fd9dd95591');
    pin19(ABSPATH.'wp-cron.php','dd1dfcbc2a02ff16ce5ccf878d4f3d2ad9f5b762e2d1fc39ff27a073ae9a8a53');
    require CORE.'plugin.php';
    require CORE.'cron.php';
    foreach ([
        'includes/class-form.php'=>'4f80b50a034fd060e25639b9565ebb7bf0bd8863148818f1a90f36b97a23771e',
        'includes/class-process.php'=>'5feeedaf4e2bc79d492675762f1ebaf31ed1a5793f70bcdea7999cf963ac7cd1',
        'src/Tasks/Task.php'=>'b68375aab53a550682220fba1b8c8cc2eb63601f43fbd1de45bae0b4479212a9',
        'vendor/woocommerce/action-scheduler/functions.php'=>'c9476e3a70e9ad7278c7723e2520e4119e946fecc0a9c60a6b3554750da951f8',
        'src/Pro/Tasks/Actions/PurgeEntriesTask.php'=>'b2ebec9cd63afc5e1e20a8cff767d5f616d2f65d6d86038ee30eefc49794e808',
        'src/Pro/Admin/Builder/PurgeEntries.php'=>'c9d765fd75171ac3bf9b02880e37577b465eb7c0928765c579cc00d12c94e7f0',
    ] as $part=>$sha) {
        $path = 'zip://'.ARCHIVE.'#wpforms/'.$part;
        pin19($path, $sha);
        require $path;
    }
    function wp_parse_args($args,$defaults) { return array_merge($defaults,$args); }
    function wpforms_decode($text) { return json_decode($text,true,flags:JSON_THROW_ON_ERROR); }
    function absint($value) { return abs((int)$value); }
    function sanitize_key($key) { return strtolower($key); }
    function wp_timezone() { return new DateTimeZone('UTC'); }
    function wpforms() { return $GLOBALS['adapter']; }
    function wpforms_get_form_fields($form,$types) { return []; }
    function wpforms_is_amp($check=false) { return false; }
    function wp_doing_ajax() { return $GLOBALS['ajax']; }
    function is_user_logged_in() {
        if ($GLOBALS['mode'] === 'inflight') {
            echo "READY\n";
            insist19(fgets(STDIN) === "CONTINUE\n", 'INFLIGHT');
        }
        throw new PassedFormGuard();
    }
    const WP_PLUGIN_DIR = '/repo/integrations/wordpress';
    const WPMU_PLUGIN_DIR = '/tmp/empty';
    $wp_plugin_paths = [];
    function wp_normalize_path($file) { return $file; }
    final class PassedFormGuard extends RuntimeException {}
    final class ActionScheduler {
        public static int $scheduled = 0;
        public static function is_initialized($caller) { return true; }
        public static function factory() { return new self(); }
        public function create($args) {
            if ($args['hook'] !== 'unrelated_task') { self::$scheduled++; }
            return 42;
        }
    }
    final class Forms extends WPForms_Form_Handler {
        public function __construct() {}
        protected function get_single($id='',array $args=[]) {
            $config=['id'=>$id,'fields'=>[1=>['type'=>'text','id'=>1]],'settings'=>['ajax_submit'=>wp_doing_ajax()]];
            return (object)['ID'=>$id,'post_status'=>'publish','post_content'=>json_encode($config)];
        }
        protected function get_multiple(array $args=[]):array {
            return array_map(static fn($id)=>(object)['ID'=>$id,'post_content'=>json_encode($GLOBALS['settings'])],[4,6,19]);
        }
    }
    final class StorageBoundary {
        public int $selections = 0;
        public function obj($key) {
            return match ($key) {
                'form'=>new Forms(), 'anti_spam','tasks'=>$this,
                'entry'=>(object)['table_name'=>'synthetic_entries'],
                default=>throw new RuntimeException('UNEXPECTED_ACCESS'),
            };
        }
        public function validate($config,$fields,$entry) { return true; }
        public function prepare($sql,$form,$date,$limit) {
            insist19(str_starts_with($sql,'SELECT entry_id') && in_array($form,[4,6,19],true)
                && $limit===500 && abs(strtotime($date.' UTC') - (time()-365*86400)) < 5, 'DURATION');
            return $form;
        }
        public function get_col($v) {
            $this->selections++;
            // Read only. Never return an ID to the destructive method, even in a failing control.
            if (getenv('WP19_DISPOSABLE') === '1') {
                $db = new mysqli('127.0.0.1', 'root', '', 'fai_vnx02_test', 3306);
                $q = $db->prepare('SELECT count(*) FROM synthetic_entries WHERE form_id=? AND date < UTC_TIMESTAMP() - INTERVAL 365 DAY');
                $q->bind_param('i',$v);
                $q->execute();
                insist19((int)$q->get_result()->fetch_row()[0]===1, 'AGE_CONTROL');
            }
            return [];
        }
        public function is_scheduled($name) { return false; }
        public function is_usable() { return true; }
        public function create($name) { return new WPForms\Tasks\Task($name); }
    }
    $settings=['settings'=>['purge_entries_enable'=>'1','purge_entries_days'=>'365']];
    $adapter=$wpdb=new StorageBoundary();
    $task=new PurgeEntriesTask();
    $builder=new PurgeEntries();
    $builder->init();
    Plugin::register('fixture.php');
    if ($mode === 'baseline') {
        do_action('wpforms_builder_save_form',19,$settings);
        do_action(PurgeEntriesTask::ACTION);
        insist19($adapter->selections === 3 && ActionScheduler::$scheduled === 1, 'MISSING_CONTROL');
        echo "CHECKED\n";
        exit;
    }
    Hold::attach($gate);
    if ($mode === 'inflight') {
        $ajax=true;
        $_POST=['action'=>'wpforms_submit'];
        try {
            (new WPForms_Process())->process(['id'=>19,'fields'=>[1=>'Synthetic']]);
            throw new RuntimeException('ENTRY_NOT_OPEN');
        } catch (PassedFormGuard) {
            echo "CHECKED\n";
            exit;
        }
    }
    $ordinary=0;
    add_action('unrelated_task', static function () { ++$GLOBALS['ordinary']; });
    do_action('init');
    do_action('wpforms_process_complete', [], [], ['id'=>4], 910001);
    do_action(Plugin::CRON_HOOK);
    insist19(has_action('init',[Plugin::class,'recoverQueue']) === false
        && has_action(Plugin::CRON_HOOK,[Plugin::class,'runWorker']) === false
        && has_action('wpforms_process_complete',[Plugin::class,'captureSubmission']) === false, 'PLUGIN');
    if ($mode === 'forms') {
        $process=new WPForms_Process();
        foreach ([false,true] as $ajax) {
            $_POST = $ajax ? ['action'=>'wpforms_submit'] : [];
            foreach ([4,6,19] as $id) {
                $held = $id !== 6 && $phase !== 'FORMS_ONLY';
                try {
                    $process->process(['id'=>$id,'fields'=>[1=>'Synthetic']]);
                    insist19($held && str_contains($process->errors[$id]['header']??'','Manutenzione'), 'WEB');
                } catch (PassedFormGuard) {
                    insist19(!$held, 'FORM_NOT_HELD');
                }
                insist19($process->entry_id === 0, 'SAVED');
            }
        }
        echo "CHECKED\n";
        exit;
    }
    if ($mode === 'purge') {
        (new PurgeEntries())->init();
        new PurgeEntriesTask();
        do_action('wpforms_builder_save_form',19,$settings);
        $builder->manage_scheduled_task(19, $settings);
        do_action(PurgeEntriesTask::ACTION);
        denied19(fn() => $task->process(), 'WP19_NATIVE_RETENTION_HELD');
        insist19(!apply_filters('wpforms_tasks_get_tasks',[]) && $adapter->selections === 0
            && ActionScheduler::$scheduled === 0, 'RETENTION');
        insist19(as_schedule_recurring_action(time(), 86400, 'unrelated_task') === 42
            && as_schedule_single_action(time(),PurgeEntriesTask::ACTION) === 0
            && as_enqueue_async_action(PurgeEntriesTask::ACTION) === 0
            && as_schedule_cron_action(time(), '0 0 * * *', PurgeEntriesTask::ACTION) === 0, 'SCHEDULER');
        echo "CHECKED\n";
        exit;
    }
    // Only the option store and transient backend are simulated. The WordPress entry point calls die().
    function wp_raise_memory_limit($scope) {}
    function wp_using_ext_object_cache() { return true; }
    function wp_cache_get($key,$group,$force) { return $GLOBALS['transient']; }
    function get_transient($key) { return false; }
    function set_transient($key,$value) { $GLOBALS['transient']=$value; }
    function delete_transient($key) { $GLOBALS['transient']=null; }
    function get_option($key,$fallback=[]) { insist19($key==='cron','OPTION'); return $GLOBALS['events']; }
    function update_option($key,$data,$autoload) {
        insist19($key==='cron','UNEXPECTED_OPTION');
        $GLOBALS['events']=$data;
        return true;
    }
    function is_wp_error($value) { return false; }
    $at=time()-5;
    $events=['version'=>2];
    foreach ([Plugin::CRON_HOOK,PurgeEntriesTask::ACTION,'unrelated_task'] as $name) {
        $events[$at][$name][md5(serialize([]))]=['args'=>[], 'schedule'=>false];
    }
    $before=$events;
    unset($before[$at]['unrelated_task']);
    register_shutdown_function(static function () use ($before) {
        global $adapter,$ordinary,$events;
        insist19($events == $before && $ordinary === 1 && $adapter->selections === 0
            && ActionScheduler::$scheduled === 0, 'BACKLOG');
        echo "CHECKED\n";
    });
    require ABSPATH.'wp-cron.php';
}
