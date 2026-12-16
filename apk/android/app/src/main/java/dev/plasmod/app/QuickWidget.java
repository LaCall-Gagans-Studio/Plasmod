package dev.plasmod.app;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.widget.RemoteViews;

/** ホーム画面のウィジェット「すぐ書く」: アシスタントに頼む（新しいチャット） */
public class QuickWidget extends AppWidgetProvider {
    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        RemoteViews v = new RemoteViews(context.getPackageName(), R.layout.widget_quick);
        v.setOnClickPendingIntent(R.id.widget_ask, NotifyService.openIntent(context, "#/session/default/new", 7102));
        manager.updateAppWidget(ids, v);
    }
}
