package com.homedx.app

import com.homedx.app.ReceiverExportPolicy.Decision
import org.junit.Assert.assertEquals
import org.junit.Test

class ReceiverExportPolicyTest {

    private val usbPlug = listOf(
        "android.hardware.usb.action.USB_DEVICE_ATTACHED",
        "android.hardware.usb.action.USB_DEVICE_DETACHED",
    )

    @Test
    fun ftdiPermissionAction_onApi34Plus_isNotExported() {
        for (sdk in listOf(34, 35, 36, 37)) {
            assertEquals(
                Decision.NOT_EXPORTED,
                ReceiverExportPolicy.decide(sdk, listOf(ReceiverExportPolicy.FTDI_USB_PERMISSION_ACTION)),
            )
        }
    }

    @Test
    fun belowApi34_alwaysPassThrough() {
        for (sdk in listOf(26, 30, 33)) {
            assertEquals(
                Decision.PASS_THROUGH,
                ReceiverExportPolicy.decide(sdk, listOf(ReceiverExportPolicy.FTDI_USB_PERMISSION_ACTION)),
            )
            assertEquals(Decision.PASS_THROUGH, ReceiverExportPolicy.decide(sdk, usbPlug))
        }
    }

    @Test
    fun systemOnlyFilters_passThroughUnchanged() {
        assertEquals(Decision.PASS_THROUGH, ReceiverExportPolicy.decide(36, usbPlug))
        assertEquals(
            Decision.PASS_THROUGH,
            ReceiverExportPolicy.decide(
                36,
                listOf(
                    "android.bluetooth.adapter.action.STATE_CHANGED",
                    "android.bluetooth.device.action.BOND_STATE_CHANGED",
                    "android.bluetooth.device.action.PAIRING_REQUEST",
                ),
            ),
        )
    }

    @Test
    fun mixedSystemAndAppAction_isNotExported() {
        assertEquals(
            Decision.NOT_EXPORTED,
            ReceiverExportPolicy.decide(36, usbPlug + ReceiverExportPolicy.FTDI_USB_PERMISSION_ACTION),
        )
    }

    @Test
    fun unknownAction_isNotExported_neverExported() {
        assertEquals(Decision.NOT_EXPORTED, ReceiverExportPolicy.decide(36, listOf("com.example.SOME_ACTION")))
    }

    @Test
    fun emptyOrNullFilter_onApi34Plus_isNotExported() {
        // HdxApplication maps a null filter to an empty action list.
        for (sdk in listOf(34, 36)) {
            assertEquals(Decision.NOT_EXPORTED, ReceiverExportPolicy.decide(sdk, emptyList()))
        }
    }

    @Test
    fun emptyFilter_belowApi34_passThrough() {
        assertEquals(Decision.PASS_THROUGH, ReceiverExportPolicy.decide(33, emptyList()))
    }
}
