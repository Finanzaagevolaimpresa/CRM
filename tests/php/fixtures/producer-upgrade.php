<?php
declare(strict_types=1);
// dbDelta is supplied by the guarded synthetic WordPress bootstrap.
if (getenv('VNX02_MYSQL_TESTS_CONFIRMED') !== '1') {
    throw new RuntimeException('SYNTHETIC_WRAPPER_GUARD_FAILED');
}
